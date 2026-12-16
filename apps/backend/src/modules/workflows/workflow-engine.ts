import { ConflictException, HttpException, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { and, drizzle, eq, sql } from "@payflow/db/queries";
import { approvalRequests, collectionRuns, reminderDeliveries, reminderDrafts, workflowExecutions } from "@payflow/db/schema";
import { dateInIndia } from "../action-center/action-policy.js";
import { approvalEvent, requestScope } from "../approvals/approval-store.js";
import { assignedContext, type Language } from "../collections/collection-policy.js";
import type { CollectionsService } from "../collections/collections.service.js";
import { requireMembership, type Identity, type Transaction } from "../identity/tenant-access.js";
import { recordEvent } from "../receivables/audit.js";
import { pollScheduledJobs } from "../receivables/scheduler.js";
import { collectionScope, databaseAction, draftScope, eligibleTrigger, executionFacts, openApproval, type Execution } from "./workflow-actions.js";
import { evaluate } from "./workflow-rules.js";
import { admitScheduled, executionScope, versionFor } from "./workflow-schedule.js";

const due = sql`${workflowExecutions.status} in ('queued','running','waiting_approval') and ${workflowExecutions.availableAt}<=clock_timestamp()`;
const pending = ["queued", "running", "waiting_approval"];
const maxAttempts = 3;
const seconds = (now: Date, count: number) => new Date(now.getTime() + count * 1000);
type State = Partial<typeof workflowExecutions.$inferInsert>;
type Dispatch = { runId: string; token: string };

async function transition(tx: Transaction, run: Execution, now: Date, event: string, state: State, data?: Record<string, unknown>) {
  await tx.update(workflowExecutions).set({ ...state, log: [...run.log, { at: now.toISOString(), step: run.cursor, event,
    ...(data ? { data } : {}) }] }).where(executionScope(run.organizationId, run.id));
  await recordEvent(tx, { organizationId: run.organizationId, actorId: run.actorId, resourceId: run.id,
    action: "workflow." + event, metadata: { workflowId: run.workflowId, version: String(run.version), step: String(run.cursor) } });
}

async function stopAgent(tx: Transaction, run: Execution, now: Date) {
  if (!run.collectionRunId) return;
  await tx.update(collectionRuns).set({ finishedAt: now, outcome: "workflow_interrupted" })
    .where(and(collectionScope(run.organizationId, run.collectionRunId), sql`${collectionRuns.finishedAt} is null`));
}

async function withdrawApproval(tx: Transaction, run: Execution, actor: string, now: Date) {
  if (!run.approvalRequestId) return true;
  const scope = requestScope(run.organizationId, run.approvalRequestId);
  const [approval] = await tx.select().from(approvalRequests).where(scope).for("update");
  if (approval.deliveryId || approval.status === "executing" || approval.status === "executed") return false;
  if (["pending", "changes_requested", "approved"].includes(approval.status)) {
    const [updated] = await tx.update(approvalRequests).set({ status: "cancelled", updatedAt: now,
      outcome: "Workflow execution stopped" }).where(scope).returning();
    await approvalEvent(tx, updated, actor, "cancelled", "Workflow execution stopped");
  }
  return true;
}

export async function cancelExecution(tx: Transaction, org: string, workflow: string, id: string, actor: string) {
  const [run] = await tx.select().from(workflowExecutions)
    .where(and(executionScope(org, id), eq(workflowExecutions.workflowId, workflow))).for("update");
  if (!run) throw new NotFoundException("Execution not found");
  if (run.status === "cancelled") return { status: run.status };
  const now = new Date();
  if (!pending.includes(run.status) || !await withdrawApproval(tx, run, actor, now)) {
    throw new ConflictException("This execution can no longer be cancelled");
  }
  await stopAgent(tx, run, now);
  await transition(tx, { ...run, actorId: actor }, now, "cancelled", { status: "cancelled", finishedAt: now });
  return { status: "cancelled" };
}

export class WorkflowEngine implements OnModuleInit, OnModuleDestroy {
  private readonly db: ReturnType<typeof drizzle>;
  private readonly logger = new Logger(WorkflowEngine.name);
  private stopSchedule?: () => Promise<void>;
  private stopExecutions?: () => Promise<void>;

  constructor(identity: Identity, private readonly collections: CollectionsService) {
    this.db = drizzle(identity.pool);
  }

  onModuleInit() {
    if (process.env.PAYFLOW_WORKFLOW_WORKER === "0") return;
    this.stopSchedule = pollScheduledJobs(3000, () => this.runSchedule(),
      () => this.logger.warn("Workflow schedules remain due for recovery"));
    this.stopExecutions = pollScheduledJobs(3000, () => this.runDue(),
      () => this.logger.warn("Workflow executions remain due for recovery"));
  }

  async onModuleDestroy() {
    await Promise.all([this.stopSchedule?.(), this.stopExecutions?.()]);
  }

  runSchedule(now = new Date()) {
    return admitScheduled(this.db, now);
  }

  async runDue() {
    const batches = await this.db.select({ org: workflowExecutions.organizationId, id: workflowExecutions.id })
      .from(workflowExecutions).where(due).orderBy(workflowExecutions.availableAt, workflowExecutions.id).limit(48);
    for (let offset = 0; offset < batches.length; offset += 4) {
      await Promise.all(batches.slice(offset, offset + 4).map(async ({ org, id }) => {
        try {
          const dispatch = await this.db.transaction((tx) => this.process(tx, org, id));
          if (!dispatch) return;
          await this.collections.dispatch(org, dispatch.runId, dispatch.token);
          // A crash before this update leaves the persisted lease available for recovery.
          await this.db.update(workflowExecutions).set({ availableAt: sql`clock_timestamp()` }).where(and(
            executionScope(org, id), eq(workflowExecutions.status, "running"), eq(workflowExecutions.collectionRunId, dispatch.runId)));
        } catch { this.logger.warn("A workflow execution remains due for recovery"); }
      }));
    }
  }

  private async process(tx: Transaction, org: string, id: string): Promise<Dispatch | undefined> {
    await tx.execute(sql`set local statement_timeout = '10s'`);
    await tx.execute(sql`set local lock_timeout = '3s'`);
    const [run] = await tx.select().from(workflowExecutions).where(and(executionScope(org, id), due))
      .for("update", { skipLocked: true });
    if (!run) return;
    const now = new Date();
    try {
      return await tx.transaction(async (stepTx) => {
        if (run.status === "waiting_approval") {
          await this.pollApproval(stepTx, run, now);
          return;
        }
        await requireMembership(stepTx, org, run.actorId, "write", false, "workflows");
        if (now >= run.deadline) {
          await stopAgent(stepTx, run, now);
          return this.fail(stepTx, run, now, "execution_timeout");
        }
        const definition = await versionFor(stepTx, org, run.workflowId, run.version);
        if (run.matched === null) {
          const today = dateInIndia(now);
          const eligible = await eligibleTrigger(stepTx, run, definition, today);
          const matches = eligible ? evaluate(definition, await executionFacts(stepTx, run, definition, today)) : [];
          const matched = eligible && matches.every(Boolean);
          await transition(stepTx, run, now, matched ? "conditions_matched" : "conditions_skipped",
            { matched, attempts: 0, ...(matched ? {} : { status: "skipped", finishedAt: now }) }, { eligible, matches });
          return;
        }
        const step = definition.steps[run.cursor];
        if (!step) {
          await transition(stepTx, run, now, "succeeded", { status: "succeeded", finishedAt: now });
          return;
        }
        const advance: State = { cursor: run.cursor + 1, attempts: 0, status: "queued", error: null, availableAt: now };
        switch (step.kind) {
          case "delay": {
            const until = seconds(now, Number(step.config.minutes) * 60);
            await transition(stepTx, run, now, "delayed", { ...advance, availableAt: until, matched: null }, { until: until.toISOString() });
            return;
          }
          case "generate_reminder": {
            if (run.collectionRunId) {
              const [draft] = await stepTx.select({ id: reminderDrafts.id }).from(reminderDrafts)
                .where(draftScope(org, run.collectionRunId));
              if (draft) {
                // Revoke a recovered capability before moving to the approval step.
                await stopAgent(stepTx, run, now);
                await transition(stepTx, run, now, "generate_reminder", advance, { draftId: draft.id });
              } else {
                await stopAgent(stepTx, run, now);
                await this.retry(stepTx, run, now, "ai_draft_unavailable", run.attempts, { collectionRunId: null });
              }
              return;
            }
            if (!run.invoiceId) return this.fail(stepTx, run, now, "invoice_context_required");
            const context = await assignedContext(stepTx, { organizationId: org, invoiceId: run.invoiceId });
            if (context.eligibility !== "eligible") return this.fail(stepTx, run, now, "invoice_ineligible_for_reminder");
            const reservation = await this.collections.reserveRun(stepTx, org, run.invoiceId, run.actorId,
              step.config.language as Language, "manual", undefined, step.config.tone as "auto" | "formal");
            await transition(stepTx, run, now, "ai_started", { status: "running", attempts: run.attempts + 1,
              collectionRunId: reservation.runId, availableAt: seconds(now, 120) }, { runId: reservation.runId });
            return { runId: reservation.runId, token: reservation.capability! };
          }
          case "request_approval": {
            const approvalRequestId = await openApproval(stepTx, run, step);
            await transition(stepTx, run, now, "approval_requested", { status: "waiting_approval", approvalRequestId,
              attempts: 0, error: null, availableAt: seconds(now, 10) }, { approvalRequestId });
            return;
          }
          default: {
            const data = await databaseAction(stepTx, run, step, now);
            await transition(stepTx, run, now, step.kind, advance, data);
            return;
          }
        }
      });
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() < 500) {
        if (run.status === "running") await stopAgent(tx, run, now);
        await this.fail(tx, run, now, error.getStatus() === 403 ? "authorization_changed" : "action_ineligible");
        return;
      }
      // Avoid treating a polling failure as a new attempt to execute an approved action.
      if (run.status === "waiting_approval") {
        await tx.update(workflowExecutions).set({ availableAt: seconds(now, 30) }).where(executionScope(org, id));
        return;
      }
      if (run.status === "running") {
        await tx.update(workflowExecutions).set({ availableAt: seconds(now, 30) }).where(executionScope(org, id));
        return;
      }
      await this.retry(tx, run, now, "step_error", run.attempts + 1);
    }
  }

  private async pollApproval(tx: Transaction, run: Execution, now: Date) {
    const org = run.organizationId;
    const [approval] = await tx.select().from(approvalRequests).where(requestScope(org, run.approvalRequestId!));
    if (approval.status === "executed") {
      await transition(tx, run, now, "succeeded", { status: "succeeded", finishedAt: now }, { deliveryId: approval.deliveryId });
      return;
    }
    if (["cancelled", "rejected", "expired", "failed"].includes(approval.status)) {
      return this.fail(tx, run, now, "approval_" + approval.status);
    }
    if (approval.deliveryId) {
      const [delivery] = await tx.select().from(reminderDeliveries)
        .where(and(eq(reminderDeliveries.organizationId, org), eq(reminderDeliveries.id, approval.deliveryId)));
      if (delivery?.status === "uncertain") return this.fail(tx, run, now, "delivery_uncertain");
    } else {
      // The approval worker also rechecks authorization once a human approves.
      try { await requireMembership(tx, org, run.actorId, "write", false, "workflows"); }
      catch (error) {
        if (!(error instanceof HttpException) || error.getStatus() !== 403) throw error;
        if (await withdrawApproval(tx, run, run.actorId, now)) return this.fail(tx, run, now, "authorization_changed");
      }
    }
    if (now >= run.deadline) {
      const withdrawn = await withdrawApproval(tx, run, run.actorId, now);
      return this.fail(tx, run, now, withdrawn ? "approval_timeout" : "delivery_confirmation_timeout");
    }
    await tx.update(workflowExecutions).set({ availableAt: seconds(now, 10) }).where(executionScope(org, run.id));
  }

  private async retry(tx: Transaction, run: Execution, now: Date, error: string, attempts: number, state: State = {}) {
    if (attempts >= maxAttempts) return this.fail(tx, run, now, error);
    await transition(tx, run, now, "retry_scheduled", { ...state, status: "queued", attempts, error,
      availableAt: seconds(now, attempts === 1 ? 15 : 60) }, { error, attempts });
  }

  private async fail(tx: Transaction, run: Execution, now: Date, error: string) {
    await transition(tx, run, now, "failed", { status: "failed", error, finishedAt: now }, { error });
    return undefined;
  }
}
