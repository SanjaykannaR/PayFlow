import type { IncomingMessage } from "node:http";
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { and, asc, desc, eq, gt, sql } from "@payflow/db/queries";
import { workflowExecutions, workflows, workflowStatuses, workflowVersions } from "@payflow/db/schema";
import { team } from "../action-center/action-queries.js";
import { approvalHash } from "../approvals/approval-capture.js";
import { TenantAccess, type Identity, type Transaction } from "../identity/tenant-access.js";
import { recordEvent } from "../receivables/audit.js";
import { page } from "../receivables/input.js";
import { workflowManager } from "./workflow-actions.js";
import { cancelExecution } from "./workflow-engine.js";
import { conditions, preview, steps, templates, triggers, type Definition, type Facts } from "./workflow-rules.js";
import { executionScope, nextScan, versionFor, workflowScope } from "./workflow-schedule.js";

type Headers = IncomingMessage["headers"];
type Workflow = typeof workflows.$inferSelect;
type Page = { limit: number; after?: string };
const summary = (row: Workflow) => ({ id: row.id, name: row.name, trigger: row.trigger, version: row.version,
  active: !!row.activeSince, nextAt: ["daily", "weekly"].includes(row.trigger) ? row.nextAt : null, updatedAt: row.updatedAt });

async function findWorkflow(tx: Transaction, org: string, id: string, lock = false) {
  const query = tx.select().from(workflows).where(workflowScope(org, id));
  const [workflow] = lock ? await query.for("no key update") : await query;
  if (!workflow) throw new NotFoundException("Workflow not found");
  return workflow;
}

function requireVersion(workflow: Workflow, version: number) {
  if (workflow.version !== version) throw new ConflictException("Workflow version changed. Reload the workflow.");
}

async function validateManagers(tx: Transaction, org: string, definition: Definition) {
  for (const manager of new Set(definition.steps.map(({ config }) => config.manager).filter(Boolean))) {
    await workflowManager(tx, org, String(manager));
  }
}

async function saveNew(tx: Transaction, org: string, actor: string, definition: Definition, key: string, hash: string) {
  const [saved] = await tx.insert(workflows).values({ organizationId: org, name: definition.name, actorId: actor,
    trigger: definition.trigger.kind, creationKey: key, creationHash: hash }).onConflictDoNothing().returning();
  if (!saved) {
    const [previous] = await tx.select().from(workflows).where(and(eq(workflows.organizationId, org), eq(workflows.creationKey, key)));
    if (!previous || previous.creationHash !== hash) throw new ConflictException("Idempotency key payload differs");
    return summary(previous);
  }
  await validateManagers(tx, org, definition);
  await tx.insert(workflowVersions).values({ organizationId: org, workflowId: saved.id, version: 1, actorId: actor, definition });
  await recordEvent(tx, { organizationId: org, actorId: actor, resourceId: saved.id, action: "workflow.created", metadata: { version: "1" } });
  return summary(saved);
}

export class WorkflowService {
  private readonly access: TenantAccess;
  constructor(identity: Identity) { this.access = new TenantAccess(identity); }

  catalog(headers: Headers, org: string) {
    return this.access.within(headers, org, "owner_read", async (tx) => ({
      triggers, conditions, steps, templates, statuses: workflowStatuses, managers: (await team(tx, org)).filter((person) => person.manager),
    }));
  }

  list(headers: Headers, org: string, { limit, after }: Page) {
    return this.access.within(headers, org, "owner_read", async (tx) => {
      const rows = await tx.select().from(workflows).where(and(eq(workflows.organizationId, org),
        after ? gt(workflows.id, after) : undefined)).orderBy(asc(workflows.id)).limit(limit + 1);
      const { rows: [dashboard] } = await tx.execute(sql`select
        (select count(*)::int from payflow.workflows where organization_id=${org} and active_since is not null) as active,
        (select count(*)::int from payflow.workflows where organization_id=${org} and active_since is null) as inactive,
        count(*) filter(where e.status='succeeded')::int as succeeded,
        count(*) filter(where e.status='failed')::int as failed,
        count(*) filter(where e.status='waiting_approval' and a.status in ('pending','changes_requested') and a.expires_at>now())::int as approvals,
        (count(*) filter(where e.status='queued') + (select count(*) from payflow.workflows where organization_id=${org} and active_since is not null
          and trigger in ('daily','weekly')))::int as scheduled
        from payflow.workflow_executions e left join payflow.approval_requests a
        on a.organization_id=e.organization_id and a.id=e.approval_request_id where e.organization_id=${org}`);
      return { ...page(rows.map(summary), limit), dashboard };
    }, { isolationLevel: "repeatable read" });
  }

  get(headers: Headers, org: string, id: string) {
    return this.access.within(headers, org, "owner_read", async (tx) => {
      const workflow = await findWorkflow(tx, org, id);
      return { ...summary(workflow), definition: await versionFor(tx, org, id, workflow.version) };
    }, { isolationLevel: "repeatable read" });
  }

  create(headers: Headers, org: string, key: string, definition: Definition) {
    return this.access.within(headers, org, "write", (tx, actor) =>
      saveNew(tx, org, actor, definition, key, approvalHash(["create", actor, definition])));
  }

  duplicate(headers: Headers, org: string, id: string, version: number, key: string) {
    return this.access.within(headers, org, "write", async (tx, actor) => {
      await findWorkflow(tx, org, id);
      const [saved] = await tx.select({ definition: workflowVersions.definition }).from(workflowVersions)
        .where(and(eq(workflowVersions.organizationId, org), eq(workflowVersions.workflowId, id), eq(workflowVersions.version, version)));
      if (!saved) throw new NotFoundException("Workflow version not found");
      const definition = saved.definition as Definition;
      return saveNew(tx, org, actor, { ...definition, name: definition.name.slice(0, 113) + " (copy)" },
        key, approvalHash(["duplicate", actor, id, version]));
    });
  }

  edit(headers: Headers, org: string, id: string, version: number, definition: Definition) {
    return this.access.within(headers, org, "write", async (tx, actor) => {
      const workflow = await findWorkflow(tx, org, id, true);
      const previous = await versionFor(tx, org, id, workflow.version);
      if (approvalHash(previous) === approvalHash(definition) && [version, version + 1].includes(workflow.version)) return summary(workflow);
      requireVersion(workflow, version);
      await validateManagers(tx, org, definition);
      const now = new Date();
      const triggerChanged = approvalHash(previous.trigger) !== approvalHash(definition.trigger);
      const [updated] = await tx.update(workflows).set({ name: definition.name, trigger: definition.trigger.kind,
        version: version + 1, actorId: actor, updatedAt: now,
        ...(workflow.activeSince && triggerChanged ? { activeSince: now, nextAt: nextScan(definition.trigger, now), scannedOn: null } : {}),
      }).where(workflowScope(org, id)).returning();
      await tx.insert(workflowVersions).values({ organizationId: org, workflowId: id, version: updated.version, actorId: actor, definition });
      await recordEvent(tx, { organizationId: org, actorId: actor, resourceId: id, action: "workflow.version_created",
        metadata: { version: String(updated.version) } });
      return summary(updated);
    });
  }

  activation(headers: Headers, org: string, id: string, version: number, active: boolean) {
    return this.access.within(headers, org, "write", async (tx, actor) => {
      const workflow = await findWorkflow(tx, org, id, true);
      requireVersion(workflow, version);
      if (active === !!workflow.activeSince) return summary(workflow);
      const definition = await versionFor(tx, org, id, version);
      if (active) await validateManagers(tx, org, definition);
      const now = new Date();
      const [updated] = await tx.update(workflows).set({ actorId: actor, activeSince: active ? now : null,
        nextAt: active ? nextScan(definition.trigger, now) : null, scannedOn: null, updatedAt: now }).where(workflowScope(org, id)).returning();
      await recordEvent(tx, { organizationId: org, actorId: actor, resourceId: id,
        action: active ? "workflow.activated" : "workflow.deactivated", metadata: { version: String(version) } });
      return summary(updated);
    });
  }

  preview(headers: Headers, org: string, definition: Definition, facts: Facts) {
    return this.access.within(headers, org, "owner_read", async (tx) => {
      await validateManagers(tx, org, definition);
      return preview(definition, facts);
    });
  }

  versions(headers: Headers, org: string, id: string, limit: number, before?: number) {
    return this.access.within(headers, org, "owner_read", async (tx) => {
      await findWorkflow(tx, org, id);
      const rows = await tx.select().from(workflowVersions).where(and(eq(workflowVersions.organizationId, org),
        eq(workflowVersions.workflowId, id), before === undefined ? undefined : sql`${workflowVersions.version}<${before}`))
        .orderBy(desc(workflowVersions.version)).limit(limit + 1);
      return { items: rows.slice(0, limit), nextVersion: rows.length > limit ? rows[limit - 1].version : null };
    });
  }

  executions(headers: Headers, org: string, workflow: string, { limit, after }: Page, filter: unknown) {
    const status = workflowStatuses.find((value) => value === filter);
    if (filter !== undefined && !status) throw new BadRequestException("Unknown execution status");
    return this.access.within(headers, org, "owner_read", async (tx) => {
      await findWorkflow(tx, org, workflow);
      const scope = and(eq(workflowExecutions.organizationId, org), eq(workflowExecutions.workflowId, workflow));
      const [cursor] = after ? await tx.select({ id: workflowExecutions.id, date: workflowExecutions.createdAt }).from(workflowExecutions)
        .where(and(scope, eq(workflowExecutions.id, after))) : [];
      if (after && !cursor) throw new NotFoundException("Execution cursor not found");
      const rows = await tx.select({ id: workflowExecutions.id, status: workflowExecutions.status, version: workflowExecutions.version,
        createdAt: workflowExecutions.createdAt, availableAt: workflowExecutions.availableAt, finishedAt: workflowExecutions.finishedAt,
        error: workflowExecutions.error, approvalRequestId: workflowExecutions.approvalRequestId }).from(workflowExecutions)
        .where(and(scope, status ? eq(workflowExecutions.status, status) : undefined, cursor ? sql`
          (${workflowExecutions.createdAt},${workflowExecutions.id}) < (
            select e.created_at,e.id from payflow.workflow_executions e where e.organization_id=${org} and e.id=${cursor.id}
          )` : undefined)).orderBy(desc(workflowExecutions.createdAt), desc(workflowExecutions.id)).limit(limit + 1);
      return page(rows, limit);
    });
  }

  execution(headers: Headers, org: string, workflow: string, id: string) {
    return this.access.within(headers, org, "owner_read", async (tx) => {
      const [execution] = await tx.select().from(workflowExecutions)
        .where(and(executionScope(org, id), eq(workflowExecutions.workflowId, workflow)));
      if (!execution) throw new NotFoundException("Execution not found");
      return execution;
    });
  }

  cancel(headers: Headers, org: string, workflow: string, id: string) {
    return this.access.within(headers, org, "write", (tx, actor) => cancelExecution(tx, org, workflow, id, actor));
  }
}
