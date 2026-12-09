import { ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { activeDisputeStatusSql, and, eq, sql } from "@payflow/db/queries";
import { disputeActivity, disputeEvidence, disputes } from "@payflow/db/schema";
import { managerAccess } from "../action-center/action-queries.js";
import type { Transaction } from "../identity/tenant-access.js";
import { page } from "../receivables/input.js";
import type { dashboardInput } from "./dispute-input.js";

export type Dispute = typeof disputes.$inferSelect;
export const caseScope = (org: string, id: string) => and(eq(disputes.organizationId, org), eq(disputes.id, id));
export const evidenceFields = { id: disputeEvidence.id, name: disputeEvidence.name, kind: disputeEvidence.kind, summary: disputeEvidence.summary,
  mediaType: disputeEvidence.mediaType, size: disputeEvidence.size, actorId: disputeEvidence.actorId, createdAt: disputeEvidence.createdAt };
export function serializeCase(row: Dispute) { return { ...row, amountPaise: row.amountPaise?.toString() ?? null }; }
export const activityScope = (org: string, id: string, record: string) => and(eq(disputeActivity.organizationId, org),
  eq(disputeActivity.disputeId, id), eq(disputeActivity.id, record));

export async function findCase(tx: Transaction, org: string, id: string, lock = false) {
  const query = tx.select().from(disputes).where(caseScope(org, id));
  const [row] = lock ? await query.for("update") : await query;
  if (!row) throw new NotFoundException("Dispute not found");
  return row;
}

export async function requireCaseOperator(tx: Transaction, row: Dispute, actor: string) {
  if (row.assignee !== actor && !await managerAccess(tx, row.organizationId, actor)) {
    throw new ForbiddenException("Only the assigned member or a manager can update this case");
  }
}
export function requireCaseVersion(row: Dispute, version: number | undefined) {
  if (version !== undefined && row.version !== version) throw new ConflictException("Case changed. Refresh and retry.");
}

const exposure = sql`least(i.balance_paise,coalesce(d.amount_paise,i.balance_paise))`;
const from = sql`from payflow.disputes d
  join payflow.invoices i on i.organization_id=d.organization_id and i.id=d.invoice_id
  join payflow.customers c on c.organization_id=i.organization_id and c.id=i.customer_id
  left join payflow.member m on m."organizationId"=d.organization_id and m."userId"=d.assignee
  left join payflow."user" u on u.id=m."userId"`;

export async function dashboard(tx: Transaction, org: string, filter: ReturnType<typeof dashboardInput>) {
  const active = sql`d.status in (${activeDisputeStatusSql})`;
  const { rows: [metrics] } = await tx.execute(sql`select count(*) filter(where ${active})::int as active,
    coalesce(sum(${exposure}) filter(where ${active}),0)::text as "disputedPaise",
    count(*) filter(where ${active} and d.priority in ('high','urgent'))::int as "highPriority",
    count(*) filter(where d.status='awaiting_customer')::int as "awaitingCustomer",
    count(*) filter(where d.resolved_at is not null)::int as resolved,
    round(avg(extract(epoch from (d.resolved_at-d.created_at)))/3600)::int as "averageResolutionHours"
    ${from} where d.organization_id=${org}`);
  const { rows } = await tx.execute<{ id: string }>(sql`select d.id,d.case_number as "caseNumber",d.status,d.priority,d.category,
    d.reason,d.updated_at as "updatedAt",i.id as "invoiceId",i.number as "invoiceNumber",
    c.id as "customerId",c.name as customer,u.name as "assignedName",
    ${exposure}::text as "exposurePaise",coalesce(d.amount_paise,i.balance_paise)::text as "claimedPaise"
    ${from} where d.organization_id=${org}
    ${filter.status === "active" ? sql`and ${active}` : filter.status === "all" ? sql`` : sql`and d.status=${filter.status}`}
    ${filter.priority ? sql`and d.priority=${filter.priority}` : sql``}
    ${filter.category ? sql`and d.category=${filter.category}` : sql``}
    ${filter.search ? sql`and (position(lower(${filter.search}) in lower(c.name))>0
      or position(lower(${filter.search}) in lower(i.number))>0
      or position(lower(${filter.search}) in lower('DSP-'||d.case_number::text))>0)` : sql``}
    ${filter.after ? sql`and (d.updated_at,d.id)<(select f.updated_at,f.id from payflow.disputes f
      where f.organization_id=${org} and f.id=${filter.after})` : sql``}
    order by d.updated_at desc,d.id desc limit ${filter.limit + 1}`);
  return { ...page(rows, filter.limit), metrics };
}

export async function caseContext(tx: Transaction, org: string, id: string) {
  const { rows: [context] } = await tx.execute<{ invoiceId: string; invoiceNumber: string; customerId: string;
    customer: string; recipient: string | null; assignedName: string | null; balancePaise: string;
    exposurePaise: string; dueOn: string; invoiceStatus: string; archived: boolean; collectionsPaused: boolean }>(sql`
    select i.id as "invoiceId",i.number as "invoiceNumber",c.id as "customerId",c.name as customer,c.email as recipient,
      u.name as "assignedName",i.balance_paise::text as "balancePaise",${exposure}::text as "exposurePaise",
      i.due_date::text as "dueOn",i.status as "invoiceStatus",c.archived_at is not null as archived,
      c.collection_preference<>'email' as "collectionsPaused"
    ${from} where d.organization_id=${org} and d.id=${id}`);
  if (!context) throw new NotFoundException("Dispute not found");
  return context;
}

export async function activityTimeline(tx: Transaction, row: Dispute, context: Awaited<ReturnType<typeof caseContext>>,
  limit: number, after?: string) {
  const { organizationId: org, id } = row;
  const { rows } = await tx.execute<{ id: string }>(sql`select a.id,a.kind,a.channel,a.body,a.subject,a.recipient,a.strategy,
    a.created_at as "createdAt",u.name as actor,a.actor_id as "actorId",a.approved_at as "approvedAt",r.name as "approvedBy",
    coalesce(a.approved_at is not null and a.case_version=${row.version}
      and a.recipient=${context.recipient} and a.balance_paise::text=${context.balancePaise} and ${!context.archived && !context.collectionsPaused}
      and ${row.status} in (${activeDisputeStatusSql}),false) as "approvalCurrent"
    from payflow.dispute_activity a left join payflow."user" u on u.id=a.actor_id left join payflow."user" r on r.id=a.approved_by
    where a.organization_id=${org} and a.dispute_id=${id}
    ${after ? sql`and (a.created_at,a.id)<(select b.created_at,b.id from payflow.dispute_activity b
      where b.organization_id=${org} and b.dispute_id=${id} and b.id=${after})` : sql``}
    order by a.created_at desc,a.id desc limit ${limit + 1}`);
  return page(rows, limit);
}
