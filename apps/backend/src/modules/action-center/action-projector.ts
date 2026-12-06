import { Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { and, drizzle, eq, sql } from "@payflow/db/queries";
import { actionRefreshes } from "@payflow/db/schema";
import type { Identity, Transaction } from "../identity/tenant-access.js";
import { actionFacts } from "./action-facts.js";
import { dateInIndia } from "./action-policy.js";

const due = sql`${actionRefreshes.dueAt}<=clock_timestamp()`;

export async function refreshActions(tx: Transaction, org: string, today = dateInIndia(), skipLocked = false) {
  const [job] = await tx.select().from(actionRefreshes)
    .where(and(eq(actionRefreshes.organizationId, org), due)).for("update", skipLocked ? { skipLocked: true } : undefined);
  if (!job) return;
  const facts = await actionFacts(tx, org, today);
  const keys = JSON.stringify(facts.map((fact) => fact.key));
  await tx.execute(sql`
    with facts as (
      select * from jsonb_to_recordset(${JSON.stringify(facts)}::jsonb) as f(
        key text,category text,source text,"resourceId" uuid,"customerId" uuid,"invoiceId" uuid,
        title text,description text,"dueDate" date,"amountPaise" numeric,priority text,score integer,reasons jsonb
      )
    ), previous as materialized (
      select t.id,t.condition_active from payflow.action_tasks t join facts f on t.condition_key=f.key
      where t.organization_id=${org}
    ), saved as (
      insert into payflow.action_tasks as t (organization_id,condition_key,category,source,resource_id,customer_id,invoice_id,
        title,description,due_date,amount_paise,priority,score,reasons)
      select ${org},key,category,source,"resourceId","customerId","invoiceId",title,description,"dueDate","amountPaise",priority,score,reasons
      from facts order by key
      on conflict (organization_id,condition_key) do update set
        condition_active=true, source=excluded.source,resource_id=excluded.resource_id,
        customer_id=excluded.customer_id,invoice_id=excluded.invoice_id,
        title=excluded.title,description=excluded.description,due_date=excluded.due_date,amount_paise=excluded.amount_paise,
        priority=excluded.priority,score=excluded.score,reasons=excluded.reasons,
        status=case when t.condition_active then t.status else 'open' end,
        snoozed_until=case when t.condition_active then t.snoozed_until end,
        assignee=case when t.condition_active then t.assignee end,
        episode=t.episode+case when t.condition_active then 0 else 1 end,
        version=t.version+1,recommendation=null,recommended_at=null,updated_at=clock_timestamp()
      where not t.condition_active or
        (t.title,t.description,t.due_date,t.amount_paise,t.priority,t.score,t.reasons,t.customer_id,t.invoice_id,t.source,t.resource_id)
        is distinct from (excluded.title,excluded.description,excluded.due_date,excluded.amount_paise,
          excluded.priority,excluded.score,excluded.reasons,excluded.customer_id,excluded.invoice_id,excluded.source,excluded.resource_id)
      returning id,version,episode,assignee
    )
    insert into payflow.action_history(organization_id,task_id,version,episode,assignee,action)
    select ${org},s.id,s.version,s.episode,s.assignee,
      case when p.id is null then 'generated' when p.condition_active then 'source_updated' else 'reopened' end
    from saved s left join previous p on p.id=s.id
  `);
  await tx.execute(sql`
    with closed as (
      update payflow.action_tasks set condition_active=false,version=version+1,updated_at=clock_timestamp(),
        status=case when status in ('open','in_progress','snoozed') then 'resolved' else status end,snoozed_until=null
      where organization_id=${org} and condition_active and not (${keys}::jsonb ? condition_key)
      returning id,version,episode,assignee,status
    ), history as (
      insert into payflow.action_history(organization_id,task_id,version,episode,assignee,action)
      select ${org},id,version,episode,assignee,'condition_cleared' from closed
    )
    insert into payflow.action_notifications(organization_id,task_id,recipient,kind)
    select ${org},id,assignee,'resolved' from closed where assignee is not null and status='resolved'
  `);
  await tx.execute(sql`
    with awake as (
      update payflow.action_tasks set status='open',snoozed_until=null,version=version+1,updated_at=clock_timestamp()
      where organization_id=${org} and status='snoozed' and snoozed_until<=clock_timestamp()
      returning id,version,episode,assignee
    ), history as (
      insert into payflow.action_history(organization_id,task_id,version,episode,assignee,action)
      select ${org},id,version,episode,assignee,'snooze_ended' from awake
    )
    insert into payflow.action_notifications(organization_id,task_id,recipient,kind)
    select ${org},id,assignee,'snooze_ended' from awake where assignee is not null
  `);
  await tx.update(actionRefreshes).set({ dueAt: sql`clock_timestamp()+interval '60 seconds'` })
    .where(eq(actionRefreshes.organizationId, org));
}

export class ActionProjector implements OnModuleInit, OnModuleDestroy {
  private readonly db: ReturnType<typeof drizzle>;
  private readonly logger = new Logger(ActionProjector.name);
  private running?: Promise<void>;
  private timer?: NodeJS.Timeout;

  constructor(identity: Identity) { this.db = drizzle(identity.pool); }

  onModuleInit() {
    if (process.env.PAYFLOW_ACTION_WORKER === "0") return;
    const tick = () => {
      if (this.running) return;
      this.running = this.runDue().catch(() => this.logger.warn("Action Center refresh will retry"))
        .finally(() => { this.running = undefined; });
    };
    this.timer = setInterval(tick, 5000);
    this.timer.unref();
    tick();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.running;
  }

  async runDue(today = dateInIndia()) {
    const jobs = await this.db.select({ org: actionRefreshes.organizationId }).from(actionRefreshes)
      .where(due).orderBy(actionRefreshes.dueAt, actionRefreshes.organizationId).limit(25);
    for (const { org } of jobs) {
      try { await this.db.transaction((tx) => refreshActions(tx, org, today, true)); }
      catch { this.logger.warn("A tenant refresh remains due for retry"); }
    }
  }
}
