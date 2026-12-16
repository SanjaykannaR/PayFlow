import { submitApproval } from "../approvals/approval-store.js";
import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { and, eq, inArray, sql } from "@payflow/db/queries";
import { approvalRequests, bankImports, bankTransactions, paymentActions, reconciliationEvents } from "@payflow/db/schema";
import { requireMembership, TenantAccess, type Transaction } from "../identity/tenant-access.js";
import { findInvoice } from "../invoices/invoices.service.js";
import { allocationTotal, allocationsInput, paymentHash, paymentInput } from "../payments/payment-input.js";
import { changePayment, lockPayment, lockReceiptRecording, recordPayment } from "../payments/payments.service.js";
import { recordEvent } from "../receivables/audit.js";
import { identifier, object, page, requiredText } from "../receivables/input.js";
import type { normalizeStatement } from "./bank-csv.js";
import { matchingRule, type Suggestion } from "./matching-engine.js";
import { bankTextContains, manualTargets, normalizedBankText, serializeTransaction, suggestionsFor, type BankTransaction } from "./reconciliation-queries.js";

type Headers = IncomingMessage["headers"];
type Statement = ReturnType<typeof normalizeStatement>;
type Allocations = ReturnType<typeof allocationsInput>;
type Action = ReturnType<typeof reconciliationAction>;
const scope = (org: string, id: string) => and(eq(bankTransactions.organizationId, org), eq(bankTransactions.id, id));

export function reconciliationAction(body: unknown) {
  const value = object(body, ["kind", "suggestionId", "paymentId", "allocations", "note"]);
  switch (value.kind) {
    case "confirm":
    case "reject": {
      const fields = object(body, ["kind", "suggestionId"]);
      if (typeof fields.suggestionId !== "string" || !/^[a-f0-9]{64}$/.test(fields.suggestionId)) {
        throw new BadRequestException("Choose a valid suggestion");
      }
      return { kind: value.kind, suggestionId: fields.suggestionId } as const;
    }
    case "link":
      return { kind: value.kind, paymentId: identifier(object(body, ["kind", "paymentId"]).paymentId, "paymentId") } as const;
    case "allocate":
      return { kind: value.kind, allocations: allocationsInput(object(body, ["kind", "allocations"]).allocations) } as const;
    case "unmatch":
    case "exclude":
    case "restore":
    case "note":
      return { kind: value.kind, note: requiredText(object(body, ["kind", "note"]).note, "Note or reason", 500) } as const;
    default: throw new BadRequestException("Choose a reconciliation action");
  }
}

async function findBank(tx: Transaction, org: string, id: string, lock = false) {
  const query = tx.select().from(bankTransactions).where(scope(org, id));
  const [bank] = lock ? await query.for("update") : await query;
  if (!bank) throw new NotFoundException("Bank transaction not found");
  return bank;
}

async function classifyRows(tx: Transaction, org: string, statement: Statement) {
  const fingerprints = [...new Set(statement.rows.map((row) => row.fingerprint))];
  const existing = fingerprints.length ? await tx.select({ id: bankTransactions.id, fingerprint: bankTransactions.fingerprint })
    .from(bankTransactions).where(and(eq(bankTransactions.organizationId, org), eq(bankTransactions.source, statement.source),
      inArray(bankTransactions.fingerprint, fingerprints), sql`${bankTransactions.duplicateOf} is null`)) : [];
  const canonical = new Map(existing.map(({ id, fingerprint }) => [fingerprint, id]));
  return statement.rows.map((row) => {
    const id = randomUUID();
    const duplicateOf = canonical.get(row.fingerprint) ?? null;
    if (!duplicateOf) canonical.set(row.fingerprint, id);
    return { ...row, id, duplicateOf, status: duplicateOf ? "duplicate" as const : "unmatched" as const };
  });
}

async function importResult(tx: Transaction, org: string, id: string, replayed: boolean) {
  const { rows: [counts] } = await tx.execute<{ imported: number; duplicates: number }>(sql`
    select count(*)::int as imported,count(duplicate_of)::int as duplicates
    from payflow.bank_transactions where organization_id=${org} and import_id=${id}`);
  return { id, ...counts, replayed };
}

function requireOpenCredit(bank: BankTransaction) {
  if (bank.status !== "unmatched" || bank.amountPaise <= 0n) throw new ConflictException("Choose an unmatched bank credit");
}

async function linkPayment(tx: Transaction, bank: BankTransaction, paymentId: string) {
  const org = bank.organizationId;
  const payment = await lockPayment(tx, org, paymentId);
  if (payment.amountPaise !== bank.amountPaise) throw new ConflictException("Payment amount differs from the bank credit");
  const [reversal] = await tx.select({ id: paymentActions.paymentId }).from(paymentActions)
    .where(and(eq(paymentActions.organizationId, org), eq(paymentActions.paymentId, paymentId), eq(paymentActions.kind, "reverse")));
  if (reversal) throw new ConflictException("This payment was reversed");
  const [linked] = await tx.select({ id: bankTransactions.id }).from(bankTransactions)
    .where(and(eq(bankTransactions.organizationId, org), eq(bankTransactions.paymentId, paymentId)));
  if (linked) throw new ConflictException("This payment is already linked to a bank transaction");
  return payment.id;
}

async function createPayment(tx: Transaction, bank: BankTransaction, actor: string, allocations: Allocations, key: string) {
  if (allocationTotal(allocations) !== bank.amountPaise) throw new ConflictException("Allocations must use the full bank credit");
  const org = bank.organizationId;
  const { customerId } = await findInvoice(tx, org, allocations[0].invoiceId);
  await lockReceiptRecording(tx, org);
  // An existing receipt with strong evidence must be linked instead of recorded again.
  const { rows: [existing] } = await tx.execute(sql`
    select p.id from payflow.payments p where p.organization_id=${org}
      and not exists (select 1 from payflow.payment_actions a where a.organization_id=p.organization_id
        and a.payment_id=p.id and a.kind='reverse')
      and (lower(p.transaction_reference)=lower(${bank.reference}) or
        (p.amount_paise=${String(bank.amountPaise)}::bigint and
          ${bankTextContains(sql`p.transaction_reference`, sql`' ' || ${normalizedBankText(sql`${bank.description}::text`)} || ' '`, 4)}) or
        (p.customer_id=${customerId} and p.amount_paise=${String(bank.amountPaise)}::bigint and
          abs(p.received_on-${bank.postedOn}::date)<=3 and
          (p.transaction_reference is null or ${bank.reference}::text is null)))
    limit 1
  `);
  if (existing) throw new ConflictException("An existing receipt may represent this bank credit. Review the existing payment before matching.");

  const { rows: [reserved] } = await tx.execute(sql`select id from payflow.payments
    where organization_id=${org} and method='bank_transfer' and lower(transaction_reference)=lower(${bank.reference}) limit 1`);
  // Reversed receipts retain their references. The bank transaction remains the original source of truth.
  const reference = bank.reference && !reserved ? bank.reference : "bank/" + bank.id + "/" + key;
  const data = paymentInput({ customerId, method: "bank_transfer", receivedOn: bank.postedOn,
    transactionReference: reference, amountPaise: String(bank.amountPaise),
    allocations: allocations.map((item) => ({ invoiceId: item.invoiceId, amountPaise: String(item.amountPaise) })) }, randomUUID());
  const payment = await recordPayment(tx, org, actor, data);
  return payment.id;
}

async function currentSuggestion(tx: Transaction, bank: BankTransaction, id: string): Promise<Suggestion> {
  requireOpenCredit(bank);
  const [result] = await suggestionsFor(tx, bank.organizationId, bank.id);
  const suggestion = result?.suggestions.find((item) => item.id === id);
  if (!suggestion) throw new ConflictException("This suggestion changed. Reload the transaction and review again.");
  return suggestion;
}

export class ReconciliationService {
  constructor(private readonly access: TenantAccess) {}

  inspect(headers: Headers, org: string, inspect: () => { headers: string[] }) {
    return this.access.within(headers, org, "write", async () => ({ columns: inspect().headers }));
  }

  preview(headers: Headers, org: string, read: () => Statement) {
    return this.access.within(headers, org, "write", async (tx) => {
      const statement = read();
      const rows = await classifyRows(tx, org, statement);
      return { source: statement.source, errors: statement.errors, rows: rows.map(
        ({ rowNumber, postedOn, amountPaise, reference, description, duplicateOf }) =>
          ({ rowNumber, postedOn, amountPaise: String(amountPaise), reference, description, duplicate: Boolean(duplicateOf) })) };
    });
  }

  import(headers: Headers, org: string, read: () => Statement) {
    return this.access.within(headers, org, "write", async (tx, actorId) => {
      const statement = read();
      const { source, fileHash, errors } = statement;
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"bank-import:" + org + ":" + source},0))`);
      const [prior] = await tx.select({ id: bankImports.id }).from(bankImports).where(and(eq(bankImports.organizationId, org),
        eq(bankImports.fileHash, fileHash), eq(bankImports.source, source)));
      if (prior) return importResult(tx, org, prior.id, true);
      if (errors.length) throw new BadRequestException({ message: "Correct the invalid statement records before importing", errors });
      const [batch] = await tx.insert(bankImports).values({ organizationId: org, source, fileHash, actorId }).returning({ id: bankImports.id });
      const rows = await classifyRows(tx, org, statement);
      await tx.insert(bankTransactions).values(rows.map((row) => ({ ...row, source, organizationId: org, importId: batch.id })));
      const result = await importResult(tx, org, batch.id, false);
      await recordEvent(tx, { organizationId: org, actorId, resourceId: batch.id, action: "reconciliation.imported",
        metadata: { rows: String(result.imported), duplicates: String(result.duplicates) } });
      return result;
    });
  }

  dashboard(headers: Headers, org: string) {
    return this.access.within(headers, org, "read", async (tx) => {
      const { rows: [totals] } = await tx.execute<{ imported: number; matched: number; unmatched: number; duplicates: number;
        excluded: number; unreconciledPaise: string }>(sql`
        select count(*)::int as imported, count(*) filter (where status='matched')::int as matched,
          count(*) filter (where status='unmatched')::int as unmatched, count(*) filter (where status='duplicate')::int as duplicates,
          count(*) filter (where status='excluded')::int as excluded,
          coalesce(sum(amount_paise) filter (where status='unmatched' and amount_paise>0),0)::text as "unreconciledPaise"
        from payflow.bank_transactions where organization_id=${org}`);
      const ranked = await suggestionsFor(tx, org);
      return { ...totals, suggested: ranked.filter((result) => result.suggestions.length > 0).length };
    }, { isolationLevel: "repeatable read" });
  }

  list(headers: Headers, org: string, limit: number, after?: string, status?: BankTransaction["status"], q?: string) {
    return this.access.within(headers, org, "read", async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(sql`
        select id, source, posted_on::text as "postedOn", amount_paise::text as "amountPaise", reference, description,
          status, duplicate_of as "duplicateOf", payment_id as "paymentId"
        from payflow.bank_transactions where organization_id=${org}
          ${status ? sql`and status=${status}` : sql``} ${after ? sql`and id>${after}` : sql``}
          ${q ? sql`and strpos(lower(concat_ws(' ',source,reference,description,id)),lower(${q}))>0` : sql``}
        order by id limit ${limit + 1}`);
      return page(rows, limit);
    });
  }

  async detail(tx: Transaction, bank: BankTransaction, before?: number) {
    const org = bank.organizationId;
    const { rows } = await tx.execute<{ sequence: number }>(sql`
      select e.sequence, e.kind, e.payment_id as "paymentId", e.suggestion_id as "suggestionId", e.note,
        e.actor_id as "actorId",u.name as actor,e.created_at as "createdAt"
      from payflow.reconciliation_events e left join payflow."user" u on u.id=e.actor_id
      where e.organization_id=${org} and e.transaction_id=${bank.id}
        ${before ? sql`and e.sequence<${before}` : sql``} order by e.sequence desc limit 26`);
    const { rows: [source] } = await tx.execute(sql`select i.created_at as "createdAt",i.actor_id as "actorId",u.name as actor
      from payflow.bank_imports i left join payflow."user" u on u.id=i.actor_id where i.organization_id=${org} and i.id=${bank.importId}`);
    const [ranked] = bank.status === "unmatched" ? await suggestionsFor(tx, org, bank.id) : [];
    return { ...serializeTransaction(bank), import: source, ruleVersion: matchingRule, suggestions: ranked?.suggestions ?? [],
      history: rows.slice(0, 25), nextBefore: rows.length > 25 ? rows[24].sequence : null };
  }

  get(headers: Headers, org: string, id: string, before?: number) {
    return this.access.within(headers, org, "read", async (tx) => this.detail(tx, await findBank(tx, org, id), before),
      { isolationLevel: "repeatable read" });
  }

  targets(headers: Headers, org: string, id: string, kind: "invoice" | "payment", q: string | undefined, limit: number, after?: string) {
    return this.access.within(headers, org, "read", async (tx) => {
      const bank = await findBank(tx, org, id);
      requireOpenCredit(bank);
      return manualTargets(tx, bank, kind, q, limit, after);
    });
  }

  change(headers: Headers, org: string, id: string, key: string, action: Action) {
    return this.access.within(headers, org, "write", async (tx, actorId) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"reconciliation:" + org + ":" + key},0))`);
      const [proposal] = await tx.select({ id: approvalRequests.id }).from(approvalRequests)
        .where(and(eq(approvalRequests.organizationId, org), eq(approvalRequests.creationKey, key)));
      if (action.kind === "confirm" || (action.kind === "unmatch" && (proposal || (await findBank(tx, org, id, true)).createdPayment))) {
        if (action.kind === "unmatch") await requireMembership(tx, org, actorId, "write", false, "reversals");
        const [prior] = await tx.select({ id: reconciliationEvents.idempotencyKey }).from(reconciliationEvents)
          .where(and(eq(reconciliationEvents.organizationId, org), eq(reconciliationEvents.idempotencyKey, key)));
        if (prior) throw new ConflictException("Idempotency key payload differs");
        return submitApproval(tx, org, actorId, { type: "reconciliation", resourceId: id,
          ...(action.kind === "confirm" ? { operation: "confirm", suggestionId: action.suggestionId }
            : { operation: "unmatch", reason: action.note }) }, { key });
      }
      if (proposal) throw new ConflictException("Idempotency key payload differs");
      return this.changeInTransaction(tx, org, actorId, id, key, action);
    });
  }

  async changeInTransaction(tx: Transaction, org: string, actorId: string, id: string, key: string, action: Action) {
    const requestHash = paymentHash([id, action.kind === "allocate" ? {
      kind: action.kind, allocations: action.allocations.map((entry) => [entry.invoiceId, String(entry.amountPaise)]),
    } : action]);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"reconciliation:" + org + ":" + key},0))`);
    const bank = await findBank(tx, org, id, true);
    const [replay] = await tx.select({ requestHash: reconciliationEvents.requestHash }).from(reconciliationEvents)
      .where(and(eq(reconciliationEvents.organizationId, org), eq(reconciliationEvents.idempotencyKey, key)));
    if (replay) {
      if (replay.requestHash !== requestHash) throw new ConflictException("Idempotency key payload differs");
      return this.detail(tx, bank);
    }
    const outcome = await this.apply(tx, bank, actorId, key, action);
    const sequence = bank.revision + 1;
    const [updated] = await tx.update(bankTransactions).set({ ...outcome.state, revision: sequence }).where(scope(org, id)).returning();
    await tx.insert(reconciliationEvents).values({ organizationId: org, transactionId: id, actorId, idempotencyKey: key,
      requestHash, sequence, ...outcome.event });
    await recordEvent(tx, { organizationId: org, actorId, resourceId: id, action: "reconciliation." + outcome.event.kind,
      metadata: { sequence: String(sequence), ...(outcome.event.paymentId ? { paymentId: outcome.event.paymentId } : {}),
        ...(outcome.suggestion ? { suggestion: JSON.stringify({ ruleVersion: matchingRule, ...outcome.suggestion }) } : {}) } });
    return this.detail(tx, updated);
  }

  private async apply(tx: Transaction, bank: BankTransaction, actorId: string, key: string, action: Action):
    Promise<{ state?: Partial<Pick<BankTransaction, "paymentId" | "status" | "createdPayment">>;
      suggestion?: ReturnType<typeof suggestionAudit>;
      event: Pick<typeof reconciliationEvents.$inferInsert, "kind" | "note" | "paymentId" | "suggestionId"> }> {
    switch (action.kind) {
      case "note": return { event: { kind: "note", note: action.note } };
      case "exclude":
        if (bank.status !== "unmatched") throw new ConflictException("Only unmatched rows can be excluded");
        return { state: { status: "excluded" }, event: { kind: "excluded", note: action.note } };
      case "restore":
        if (bank.status !== "excluded") throw new ConflictException("Only excluded rows can be restored");
        return { state: { status: "unmatched" }, event: { kind: "restored", note: action.note } };
      case "unmatch":
        if (bank.status !== "matched" || !bank.paymentId) throw new ConflictException("Only matched rows can be unmatched");
        if (bank.createdPayment) await changePayment(tx, bank.organizationId, actorId, bank.paymentId, key,
          { kind: "reverse", reason: action.note }, bank.id);
        return { state: { status: "unmatched", paymentId: null, createdPayment: false },
          event: { kind: "unmatched", paymentId: bank.paymentId, note: action.note } };
      case "reject": {
        const candidate = await currentSuggestion(tx, bank, action.suggestionId);
        return { event: { kind: "rejected", suggestionId: action.suggestionId }, suggestion: suggestionAudit(candidate) };
      }
      default: {
        requireOpenCredit(bank);
        const candidate = action.kind === "confirm" ? await currentSuggestion(tx, bank, action.suggestionId) : undefined;
        const target = candidate ?? action;
        if (target.kind !== "link" && target.kind !== "allocate") throw new BadRequestException("Choose a match target");
        const paymentId = target.kind === "link" ? await linkPayment(tx, bank, target.paymentId)
          : await createPayment(tx, bank, actorId, allocationsInput(target.allocations.map((item) => ({
            invoiceId: item.invoiceId, amountPaise: String(item.amountPaise),
          }))), key);
        return { state: { status: "matched", paymentId, createdPayment: target.kind === "allocate" },
          suggestion: candidate ? suggestionAudit(candidate) : undefined,
          event: { kind: "matched", paymentId, suggestionId: action.kind === "confirm" ? action.suggestionId : undefined } };
      }
    }
  }
}

function suggestionAudit(candidate: Suggestion) {
  return { id: candidate.id, score: candidate.score, reasons: candidate.reasons,
    ...(candidate.kind === "link" ? { paymentId: candidate.paymentId } : {
      allocations: candidate.allocations,
    }) };
}
