import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { activeDisputeStatusSql, and, asc, eq, gt, sql } from "@payflow/db/queries";
import { actionRefreshes, cashCommands, cashEntries, cashInvoiceDates, cashOccurrences, cashSettings, cashSnapshots } from "@payflow/db/schema";
import { dateInIndia } from "../action-center/action-policy.js";
import { TenantAccess, type Identity, type Transaction } from "../identity/tenant-access.js";
import { datePlusDays } from "../invoices/invoice-input.js";
import { recordEvent } from "../receivables/audit.js";
import { page } from "../receivables/input.js";
import { cashProjection, postedNet } from "./cash-data.js";
import { isOccurrence } from "./cash-forecast.js";
import type { Assumptions, Horizon, Simulation, entryInput, settlementInput } from "./cash-input.js";

type Headers = IncomingMessage["headers"];
type Page = { limit: number; after?: string };
const consistent = { isolationLevel: "repeatable read" as const };
const entryScope = (org: string, id: string) => and(eq(cashEntries.organizationId, org), eq(cashEntries.id, id));

async function refreshTasks(tx: Transaction, org: string) {
  const now = sql`clock_timestamp()`;
  await tx.insert(actionRefreshes).values({ organizationId: org, dueAt: now }).onConflictDoUpdate({
    target: actionRefreshes.organizationId, set: { dueAt: now },
  });
}

async function audited(tx: Transaction, organizationId: string, actorId: string, resourceId: string, action: string, metadata: Record<string,string> = {}) {
  await recordEvent(tx, { organizationId, actorId, resourceId, action: "cash." + action, metadata });
  await refreshTasks(tx, organizationId);
}

async function command<T>(tx: Transaction, org: string, actor: string, key: string, payload: unknown, run: () => Promise<T>): Promise<T> {
  const scope = and(eq(cashCommands.organizationId, org), eq(cashCommands.key, key));
  const hash = createHash("sha256").update(JSON.stringify([actor, payload])).digest("hex");
  const [reserved] = await tx.insert(cashCommands).values({ organizationId: org, key, hash, result: {} }).onConflictDoNothing()
    .returning({ key: cashCommands.key });
  if (!reserved) {
    const [prior] = await tx.select().from(cashCommands).where(scope);
    if (!prior || prior.hash !== hash) throw new ConflictException("Idempotency key payload differs");
    return prior.result as T;
  }
  const result = await run();
  await tx.update(cashCommands).set({ result }).where(scope);
  return result;
}

async function lockSettings(tx: Transaction, org: string, version: number) {
  // Serialize first creation and subsequent changes even when there is no settings row.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"cash-settings:" + org},0))`);
  const [settings] = await tx.select().from(cashSettings).where(eq(cashSettings.organizationId, org)).for("update");
  if ((settings?.version ?? 0) !== version) throw new ConflictException("Cash settings changed. Refresh and retry.");
  return version + 1;
}

async function entryForUpdate(tx: Transaction, org: string, id: string, version: number) {
  const [entry] = await tx.select().from(cashEntries).where(entryScope(org, id)).for("update");
  if (!entry) throw new NotFoundException("Cash entry not found");
  if (entry.version !== version) throw new ConflictException("Cash entry changed. Refresh and retry.");
  return entry;
}

export class CashService {
  private readonly access: TenantAccess;
  constructor(identity: Identity) { this.access = new TenantAccess(identity); }

  view(headers: Headers, org: string, days: Horizon) {
    return this.access.within(headers, org, "read", (tx) => cashProjection(tx, org, dateInIndia(), days), consistent);
  }
  simulate(headers: Headers, org: string, simulation: Simulation) {
    return this.access.within(headers, org, "read", (tx) => cashProjection(tx, org, dateInIndia(), simulation.days, simulation), consistent);
  }
  balance(headers: Headers, org: string, key: string, version: number, openingPaise: string) {
    return this.access.within(headers, org, "write", (tx, actor) => command(tx, org, actor, key, ["balance", version, openingPaise], async () => {
      const next = await lockSettings(tx, org, version);
      const confirmedAt = new Date();
      const baselineNetPaise = String(await postedNet(tx, org, dateInIndia(confirmedAt)));
      const values = { version: next, confirmedAt, openingPaise, baselineNetPaise };
      await tx.insert(cashSettings).values({ organizationId: org, ...values })
        .onConflictDoUpdate({ target: cashSettings.organizationId, set: values });
      await audited(tx, org, actor, org, "balance_confirmed", { openingPaise, version: String(next) });
      return { version: next, confirmedAt: confirmedAt.toISOString() };
    }));
  }
  assumptions(headers: Headers, org: string, version: number, assumptions: Assumptions) {
    return this.access.within(headers, org, "write", async (tx, actor) => {
      const next = await lockSettings(tx, org, version);
      await tx.insert(cashSettings).values({ organizationId: org, assumptions, version: next })
        .onConflictDoUpdate({ target: cashSettings.organizationId, set: { assumptions, version: next } });
      await audited(tx, org, actor, org, "assumptions_changed", { version: String(next) });
      return { version: next };
    });
  }
  expectedDate(headers: Headers, org: string, invoice: string, expectedOn: string | null) {
    return this.access.within(headers, org, "write", async (tx, actor) => {
      const today = dateInIndia();
      if (expectedOn && (expectedOn < today || expectedOn > datePlusDays(today, 365))) {
        throw new BadRequestException("Use expected dates from today through the next year");
      }
      const { rows } = await tx.execute(sql`select 1 from payflow.invoices i where i.organization_id=${org} and i.id=${invoice}
        and (${expectedOn}::date is null or (i.status='issued' and i.balance_paise>coalesce((
          select coalesce(d.amount_paise,i.balance_paise) from payflow.disputes d where d.organization_id=i.organization_id
            and d.invoice_id=i.id and d.status in (${activeDisputeStatusSql})),0)))
        for share`);
      if (!rows.length) throw new NotFoundException("Eligible invoice not found");
      if (expectedOn) {
        const values = { actorId: actor, expectedOn, updatedAt: new Date() };
        await tx.insert(cashInvoiceDates).values({ organizationId: org, invoiceId: invoice, ...values })
          .onConflictDoUpdate({ target: [cashInvoiceDates.organizationId, cashInvoiceDates.invoiceId], set: values });
      } else await tx.delete(cashInvoiceDates).where(and(eq(cashInvoiceDates.organizationId, org), eq(cashInvoiceDates.invoiceId, invoice)));
      await audited(tx, org, actor, invoice, "expected_date_changed", { expectedOn: expectedOn ?? "" });
      return { invoiceId: invoice, expectedOn };
    });
  }
  listEntries(headers: Headers, org: string, { limit, after }: Page) {
    return this.access.within(headers, org, "read", async (tx) => {
      const rows = await tx.select().from(cashEntries).where(and(eq(cashEntries.organizationId, org),
        after ? gt(cashEntries.id, after) : undefined)).orderBy(asc(cashEntries.id)).limit(limit + 1);
      const items = page(rows, limit);
      if (!items.items.length) return { items: [], nextCursor: null };
      const ids = sql.join(items.items.map(({ id }) => sql`${id}::uuid`), sql`,`);
      const { rows: history } = await tx.execute<{ id: string; records: unknown[] }>(sql`
        select e.id, coalesce(h.records,'[]'::jsonb) as records from payflow.cash_entries e
        left join lateral (select jsonb_agg(to_jsonb(o) order by o."dueOn" desc) as records from (
          select c.due_on as "dueOn",c.state,c.settled_on as "settledOn",c.amount_paise::text as "amountPaise",c.name,c.category
          from payflow.cash_occurrences c where c.organization_id=e.organization_id and c.entry_id=e.id
          order by c.due_on desc limit 16
        ) o) h on true where e.organization_id=${org} and e.id in (${ids})`);
      const byEntry = new Map(history.map(({ id, records }) => [id, records]));
      return { ...items, items: items.items.map((entry) =>
        ({ ...entry, amountPaise: String(entry.amountPaise), history: byEntry.get(entry.id) ?? [] })) };
    }, consistent);
  }
  create(headers: Headers, org: string, key: string, input: ReturnType<typeof entryInput>) {
    const amountPaise = String(input.amountPaise);
    return this.access.within(headers, org, "write", (tx, actor) => command(tx, org, actor, key, ["entry", { ...input, amountPaise }], async () => {
      if (input.dueOn < datePlusDays(dateInIndia(), -366) || input.dueOn > datePlusDays(dateInIndia(), 3650)) {
        throw new BadRequestException("Use an entry date within the past year or next ten years");
      }
      const [entry] = await tx.insert(cashEntries).values({ organizationId: org, ...input }).returning();
      await audited(tx, org, actor, entry.id, "entry_created", { category: input.category });
      return { ...entry, amountPaise, createdAt: entry.createdAt.toISOString() };
    }));
  }
  edit(headers: Headers, org: string, id: string, version: number, input: ReturnType<typeof entryInput>) {
    return this.access.within(headers, org, "write", async (tx, actor) => {
      const entry = await entryForUpdate(tx, org, id, version);
      const { rows: [latest] } = await tx.execute<{ date: string }>(sql`
        select due_on::text as date from payflow.cash_occurrences where organization_id=${org} and entry_id=${id}
        order by due_on desc limit 1`);
      if (latest && (entry.frequency === "once" || entry.dueOn !== input.dueOn || entry.frequency !== input.frequency ||
        (input.endsOn && input.endsOn < latest.date) || (entry.category === "income") !== (input.category === "income"))) {
        throw new ConflictException("Keep the existing recurrence schedule and recorded occurrences");
      }
      if (entry.dueOn !== input.dueOn && (input.dueOn < datePlusDays(dateInIndia(), -366) || input.dueOn > datePlusDays(dateInIndia(), 3650))) {
        throw new BadRequestException("Use an entry date within the past year or next ten years");
      }
      await tx.update(cashEntries).set({ ...input, version: version + 1 }).where(entryScope(org, id));
      await audited(tx, org, actor, id, "entry_edited", { version: String(version + 1) });
      return { id, version: version + 1 };
    });
  }
  settle(headers: Headers, org: string, id: string, key: string, input: ReturnType<typeof settlementInput>) {
    return this.access.within(headers, org, "write", (tx, actor) => command(tx, org, actor, key, ["occurrence", id, input], async () => {
      const entry = await entryForUpdate(tx, org, id, input.version);
      const now = dateInIndia();
      if ((input.settledOn && input.settledOn > now) || !isOccurrence(entry, input.dueOn)) {
        throw new BadRequestException("Select a valid occurrence and a settlement date up to today");
      }
      const [saved] = await tx.insert(cashOccurrences).values({ organizationId: org, entryId: id, dueOn: input.dueOn,
        state: input.state, settledOn: input.settledOn, actorId: actor, amountPaise: entry.amountPaise,
        category: entry.category, name: entry.name }).onConflictDoNothing().returning({ dueOn: cashOccurrences.dueOn });
      if (!saved) throw new ConflictException("This occurrence is already settled or cancelled");
      await audited(tx, org, actor, id, "occurrence_" + input.state,
        { dueOn: input.dueOn, amountPaise: String(entry.amountPaise), settledOn: input.settledOn ?? "" });
      return { id, dueOn: saved.dueOn, state: input.state };
    }));
  }
  snapshot(headers: Headers, org: string, key: string, days: Horizon) {
    const save = () => this.access.within(headers, org, "write", (tx, actor) => command(tx, org, actor, key, ["snapshot", days], async () => {
      const { candidates: _candidates, ...report } = await cashProjection(tx, org, dateInIndia(), days);
      const [snapshot] = await tx.insert(cashSnapshots).values({ organizationId: org, actorId: actor, days, report, asOf: report.asOf })
        .returning({ id: cashSnapshots.id });
      await recordEvent(tx, { organizationId: org, actorId: actor, resourceId: snapshot.id, action: "cash.snapshot_saved", metadata: { days: String(days) } });
      return snapshot;
    }), consistent);
    return save().catch((error: { code?: string; cause?: { code?: string } }) => {
      if ((error.cause?.code ?? error.code) === "40001") return save();
      throw error;
    });
  }
  snapshots(headers: Headers, org: string, { limit, after }: Page) {
    return this.access.within(headers, org, "read", async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(sql`
        select id,as_of::text as "asOf",days,created_at as "createdAt",
          report->'scenarios'->'expected'->>'closingPaise' as "closingPaise"
        from payflow.cash_snapshots s where organization_id=${org}
          ${after ? sql`and (created_at,id)<(select created_at,id from payflow.cash_snapshots where organization_id=${org} and id=${after})` : sql``}
        order by created_at desc,id desc limit ${limit + 1}`);
      return page(rows, limit);
    });
  }
  saved(headers: Headers, org: string, id: string) {
    return this.access.within(headers, org, "read", async (tx) => {
      const [snapshot] = await tx.select().from(cashSnapshots)
        .where(and(eq(cashSnapshots.organizationId, org), eq(cashSnapshots.id, id)));
      if (!snapshot) throw new NotFoundException("Snapshot not found");
      return snapshot;
    });
  }
}
