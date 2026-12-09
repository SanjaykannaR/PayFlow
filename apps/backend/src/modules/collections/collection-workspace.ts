import type { IncomingMessage } from "node:http";
import { BadRequestException, Body, Controller, Get, Header, HttpCode, Param, Post, Put, Query, Req } from "@nestjs/common";
import { ApiBody, ApiQuery, ApiTags } from "@nestjs/swagger";
import { activeDisputeStatusSql, asc, eq, sql } from "@payflow/db/queries";
import { reminderDrafts } from "@payflow/db/schema";
import { TenantAccess, type Transaction } from "../identity/tenant-access.js";
import { calendarDate, object, uuidPipe } from "../receivables/input.js";
import { ApiTenantAccess, dateSchema } from "../receivables/openapi.js";
import { reminderLanguage, todayUtc } from "./collection-policy.js";
import { CollectionScheduler } from "./collection-scheduler.js";
import { eligibleReminderDrafts, readDrafts } from "./reminders.service.js";

const tabs = ["queue", "drafts", "scheduled", "communications", "promises", "activity"] as const;
type Tab = typeof tabs[number];
const pageSize = 20;

function queue(org: string, date: string) {
  return sql`
    select i.id,i.number,c.name as customer,c.id as "customerId",i.due_date::text as "dueDate",
      i.balance_paise::text as "balancePaise",(${date}::date-i.due_date) as "daysOverdue",
      a.category as risk,a.score,
      exists(select 1 from payflow.disputes d where d.organization_id=i.organization_id and d.invoice_id=i.id
        and d.status in (${activeDisputeStatusSql})) as disputed,
      c.collection_preference as preference,c.email is not null as "hasEmail",
      (i.due_date<${date}::date-30 or a.category='high') is true as "highPriority"
    from payflow.invoices i join payflow.customers c on c.organization_id=i.organization_id and c.id=i.customer_id
    left join payflow.risk_schedules s on s.organization_id=c.organization_id and s.customer_id=c.id
    left join payflow.risk_assessments a on a.organization_id=s.organization_id and a.customer_id=s.customer_id and a.id=s.latest_assessment_id
    where i.organization_id=${org} and c.archived_at is null and i.status='issued' and i.balance_paise>0
      and i.due_date<=${date}::date+3
  `;
}

const deliveryJoins = sql`from payflow.reminder_deliveries l
  join payflow.reminder_approvals a on a.organization_id=l.organization_id and a.id=l.approval_id
  join payflow.reminder_drafts d on d.organization_id=a.organization_id and d.id=a.draft_id
  join payflow.collection_runs r on r.organization_id=d.organization_id and r.id=d.run_id
  join payflow.invoices i on i.organization_id=r.organization_id and i.id=r.invoice_id
  join payflow.customers c on c.organization_id=i.organization_id and c.id=i.customer_id`;

async function dashboard(tx: Transaction, org: string, today: string) {
  const eligible = eligibleReminderDrafts(tx, org);
  const [pending] = await tx.select({ count: sql<number>`count(*)::int` }).from(eligible);
  const { rows: [report] } = await tx.execute<{
    followUp: number; highPriority: number; drafts: number; scheduled: number; promises: number;
    sent: number; queued: number; failed: number; uncertain: number; recentPaidPaise: string; recentSent: number; recentRecoveredInvoices: number;
  }>(sql`
    with q as (${queue(org, today)}),
    recent as (
      select r.invoice_id,min((l.updated_at at time zone 'UTC')::date) as sent_on
      ${deliveryJoins} where l.organization_id=${org} and l.status='sent'
        and l.updated_at>=clock_timestamp()-interval '30 days' group by r.invoice_id
    ), recovered as (
      select count(distinct r.invoice_id)::int as invoices,coalesce(sum(a.amount_paise),0)::text as paise
      from recent r join payflow.payment_allocation_ledger a on a.organization_id=${org} and a.invoice_id=r.invoice_id
        and a.reversed_on is null and a.applied_on>r.sent_on and a.applied_on<=${today}
    )
    select (select count(*)::int from q) as "followUp", (select count(*)::int from q where "highPriority") as "highPriority",
      (select count(*)::int from payflow.reminder_drafts where organization_id=${org}) as drafts,
      (select count(*)::int from payflow.collection_follow_ups where organization_id=${org} and status in ('scheduled','running')) as scheduled,
      (select count(*)::int from payflow.payment_promises where organization_id=${org} and status='open') as promises,
      count(*) filter (where status='sent')::int as sent, count(*) filter (where status in ('queued','sending'))::int as queued,
      count(*) filter (where status in ('failed','blocked'))::int as failed, count(*) filter (where status='uncertain')::int as uncertain,
      count(*) filter (where status='sent' and updated_at>=clock_timestamp()-interval '30 days')::int as "recentSent",
      (select paise from recovered) as "recentPaidPaise", (select invoices from recovered) as "recentRecoveredInvoices"
    from payflow.reminder_deliveries where organization_id=${org}
  `);
  return { ...report, pendingApprovals: pending.count };
}

async function rowsFor(tx: Transaction, org: string, today: string, tab: Tab, offset: number) {
  const limit = pageSize + 1;
  if (tab === "drafts") {
    return readDrafts(tx).where(eq(reminderDrafts.organizationId, org))
      .orderBy(sql`${reminderDrafts.createdAt} desc`, asc(reminderDrafts.id)).limit(limit).offset(offset);
  }
  const rows = {
    queue: sql`select * from (${queue(org, today)}) q order by disputed desc,"highPriority" desc,"daysOverdue" desc,id`,
    scheduled: sql`select f.invoice_id as "invoiceId",i.number,c.name as customer,f.language,f.scheduled_on::text as "scheduledOn",
      f.status,f.attempts,f.run_id as "runId",f.due_at as "dueAt"
      from payflow.collection_follow_ups f join payflow.invoices i on i.organization_id=f.organization_id and i.id=f.invoice_id
      join payflow.customers c on c.organization_id=i.organization_id and c.id=i.customer_id
      where f.organization_id=${org} order by f.updated_at desc,f.invoice_id`,
    communications: sql`select l.id,i.id as "invoiceId",i.number,c.name as customer,c.id as "customerId",d.id as "draftId",
      a.recipient,a.subject,l.status,l.updated_at as date ${deliveryJoins}
      where l.organization_id=${org} order by l.updated_at desc,l.id`,
    promises: sql`select p.id,c.id as "customerId",c.name as customer,p.due_date::text as "dueDate",p.amount_paise::text as "amountPaise",
      case when p.status='open' and p.due_date<${today} then 'missed' when p.status='kept' and p.resolved_on>p.due_date
      then 'kept late' else p.status end as status
      from payflow.payment_promises p join payflow.customers c on c.organization_id=p.organization_id and c.id=p.customer_id
      where p.organization_id=${org} order by (p.status='open') desc,p.due_date,p.id`,
    activity: sql`select r.id,r.invoice_id as "invoiceId",i.number,c.name as customer,r.source,r.language,r.outcome,
      r.created_at as "createdAt",r.prompt_tokens as "promptTokens",r.completion_tokens as "completionTokens",
      case when d.id is not null then 'drafted' when r.outcome='dispute_review' then 'review'
        when r.finished_at is not null or r.expires_at<=clock_timestamp() then 'failed' else 'running' end as status
      from payflow.collection_runs r join payflow.invoices i on i.organization_id=r.organization_id and i.id=r.invoice_id
      join payflow.customers c on c.organization_id=i.organization_id and c.id=i.customer_id
      left join payflow.reminder_drafts d on d.organization_id=r.organization_id and d.run_id=r.id
      where r.organization_id=${org} order by r.created_at desc,r.id`,
  };
  return (await tx.execute(sql`${rows[tab]} limit ${limit} offset ${offset}`)).rows;
}

@ApiTags("Collections")
@ApiTenantAccess()
@Controller("orgs/:orgId/collection-workspace")
export class CollectionWorkspaceController {
  constructor(private readonly access: TenantAccess, private readonly scheduler: CollectionScheduler) {}

  @Get()
  @Header("Cache-Control", "private, no-store")
  @ApiQuery({ name: "tab", required: false, enum: tabs.slice() })
  @ApiQuery({ name: "page", required: false, type: Number })
  get(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string,
    @Query("tab") raw: unknown, @Query("page") page: unknown) {
    const tab = raw === undefined ? "queue" : raw as Tab;
    if (!tabs.includes(tab) || (page !== undefined && (typeof page !== "string" || !/^[1-9][0-9]{0,3}$/.test(page)))) {
      throw new BadRequestException("Choose a valid collection workspace tab and page");
    }
    const current = Number(page ?? 1);
    const today = todayUtc();
    return this.access.within(request.headers, org, "owner_read", async (tx) => {
      const rows = await rowsFor(tx, org, today, tab, (current - 1) * pageSize);
      return { dashboard: await dashboard(tx, org, today), items: rows.slice(0, pageSize), page: current,
        hasMore: rows.length > pageSize, today };
    }, { isolationLevel: "repeatable read" });
  }

  @Put("follow-ups/:invoiceId")
  @ApiBody({ schema: { type: "object", required: ["scheduledOn", "language"], properties: {
    scheduledOn: dateSchema, language: { type: "string", enum: ["en", "ta"] },
  } } })
  schedule(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string,
    @Param("invoiceId", uuidPipe) id: string, @Body() raw: unknown) {
    const { scheduledOn, language } = object(raw, ["scheduledOn", "language"]);
    return this.scheduler.configure(request.headers, org, id, calendarDate(scheduledOn, "Follow-up date"), reminderLanguage(language));
  }

  @Post("follow-ups/:invoiceId/cancel")
  @HttpCode(200)
  cancel(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("invoiceId", uuidPipe) id: string) {
    return this.scheduler.cancel(request.headers, org, id);
  }
}
