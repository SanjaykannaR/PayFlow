import { createHash } from "node:crypto";
import { activeDisputeStatusSql, and, eq, sql } from "@payflow/db/queries";
import { riskAssessments, riskSchedules, riskThresholds } from "@payflow/db/schema";
import type { Transaction } from "../identity/tenant-access.js";
import { calculateRisk, defaultThresholds, riskVersion, type Behavior, type InvoiceEvidence } from "./risk-engine.js";

export type Assessment = typeof riskAssessments.$inferSelect;
export const scheduleScope = (org: string, customer: string) =>
  and(eq(riskSchedules.organizationId, org), eq(riskSchedules.customerId, customer));
export const assessmentScope = (org: string, customer: string, id: string) =>
  and(eq(riskAssessments.organizationId, org), eq(riskAssessments.customerId, customer), eq(riskAssessments.id, id));

export function serializeAssessment(row: Assessment) {
  const { fingerprint: _, outstandingPaise, ...publicFields } = row;
  return { ...publicFields, outstandingPaise: String(outstandingPaise) };
}

export async function tenantThresholds(tx: Transaction, org: string) {
  const [settings] = await tx.select({ mediumFrom: riskThresholds.mediumFrom, highFrom: riskThresholds.highFrom, revision: riskThresholds.revision })
    .from(riskThresholds).where(eq(riskThresholds.organizationId, org));
  return settings ?? defaultThresholds;
}

export async function evidenceFor(tx: Transaction, org: string, customer: string, date: string) {
  const { rows: [evidence] } = await tx.execute<{ invoices: InvoiceEvidence[]; promises: Pick<Behavior, "eligiblePromises" | "missedPromises"> }>(sql`
    with own_invoices as (
      select * from payflow.invoices where organization_id=${org} and customer_id=${customer}
        and status in ('issued','written_off')
    ), paid as (
      select a.invoice_id,sum(a.amount_paise) as cash,max(a.applied_on) as settled_on
      from own_invoices i join payflow.payment_allocation_ledger a on a.organization_id=i.organization_id and a.invoice_id=i.id
      where a.applied_on<=${date} and a.reversed_on is null
      group by a.invoice_id
    ), invoice_facts as (
      select i.id,i.number,i.due_date::text as "dueDate",i.total_paise::text as "totalPaise",i.balance_paise::text as "balancePaise",
        case when paid.cash>=i.total_paise then paid.settled_on::text end as "settledOn",
        exists(select 1 from payflow.disputes d where d.organization_id=i.organization_id and d.invoice_id=i.id
          and d.status in (${activeDisputeStatusSql})) as disputed
      from own_invoices i left join paid on paid.invoice_id=i.id
    ), promises as (
      select count(*)::int as "eligiblePromises",
        count(*) filter (where status='open' or resolved_on>due_date)::int as "missedPromises"
      from payflow.payment_promises where organization_id=${org} and customer_id=${customer}
        and ((status='open' and due_date<${date}) or (status='kept' and resolved_on<=${date}))
    )
    select coalesce((select jsonb_agg(to_jsonb(f) order by f.id) from invoice_facts f),'[]'::jsonb) as invoices,
      (select to_jsonb(promises) from promises) as promises
  `);
  return evidence;
}

// Callers hold the schedule row lock, which also serializes writes from financial-event triggers.
export async function assessLocked(tx: Transaction, schedule: typeof riskSchedules.$inferSelect, archived: boolean, date: string) {
  const { organizationId: org, customerId: customer } = schedule;
  const [latest] = schedule.latestAssessmentId ? await tx.select().from(riskAssessments)
    .where(assessmentScope(org, customer, schedule.latestAssessmentId)) : [];
  if (archived) {
    await tx.update(riskSchedules).set({ dueAt: null }).where(scheduleScope(org, customer));
    return latest ?? null;
  }
  const thresholds = await tenantThresholds(tx, org);
  const { invoices, promises } = await evidenceFor(tx, org, customer, date);
  const calculated = calculateRisk(invoices, promises, date, thresholds);
  const { result, invoiceResults, behavior, outstandingPaise } = calculated;
  const fingerprint = createHash("sha256").update(JSON.stringify(
    [riskVersion, thresholds, result, invoiceResults, behavior, String(outstandingPaise)],
  )).digest("hex");
  const [current] = latest?.fingerprint === fingerprint ? [latest] : await tx.insert(riskAssessments).values({
    organizationId: org, customerId: customer, version: riskVersion, calculatedOn: date, fingerprint, outstandingPaise,
    score: result.score, category: result.category, result, invoiceResults, behavior,
    thresholdRevision: thresholds.revision, mediumFrom: thresholds.mediumFrom, highFrom: thresholds.highFrom,
  }).returning();
  await tx.update(riskSchedules).set({ latestAssessmentId: current.id,
    dueAt: sql`((${date}::date + 1)::timestamp at time zone 'UTC')` }).where(scheduleScope(org, customer));
  return current;
}
