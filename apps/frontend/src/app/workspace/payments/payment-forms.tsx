"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { parseRupees, rupeeInput, rupees, type Page } from "../invoices/receivables";
import { paymentMethods, paymentPath, type PaymentDetail } from "./payment-data";
import styles from "./payments.module.css";

type Customer = { id: string; name: string };
type OpenInvoice = { id: string; number: string; balancePaise: string };

async function request(path: string, init?: RequestInit) {
  const response = await fetch(path, init);
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(Array.isArray(data?.message) ? data.message.join(" ") : data?.message ?? "The request failed. Try again.");
  return data;
}

function usePaymentSubmit() {
  const router = useRouter();
  const retry = useRef<{ operation: string; key: string } | null>(null);
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function post<Result = PaymentDetail>(path: string, body: object | FormData, message: string): Promise<Result | null> {
    if (busy.current) return null;
    busy.current = true;
    setPending(true);
    setError("");
    setNotice("");
    try {
      const multipart = body instanceof FormData;
      const payload = multipart ? body : JSON.stringify(body);
      const operation = path + payload;
      if (!multipart && retry.current?.operation !== operation) retry.current = { operation, key: crypto.randomUUID() };
      const data = await request(path, { method: "POST", body: payload,
        headers: !multipart && retry.current ? { "Content-Type": "application/json", "Idempotency-Key": retry.current.key } : {} });
      retry.current = null;
      setNotice(message);
      router.refresh();
      return data;
    } catch (cause) {
      setError((cause as Error).message);
      return null;
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return { post, pending, error, setError, notice };
}

function Feedback({ error, notice }: { error: string; notice: string }) {
  return <>{error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}</>;
}

function CustomerPicker({ base, customer, onSelect }: { base: string; customer: string; onSelect: (id: string) => void }) {
  const [term, setTerm] = useState("");
  const [q, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<{ items: Customer[]; total: number; pageSize: number } | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Customer | undefined>();
  const included = result?.items.some((item) => item.id === customer);
  useEffect(() => {
    const abort = new AbortController();
    request(base + "/customers/directory?" + new URLSearchParams({ q, page: String(page), status: "all" }), { signal: abort.signal })
      .then((data) => { setResult(data); setError(""); })
      .catch((cause: Error) => { if (!abort.signal.aborted) setError(cause.message); })
      .finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [base, q, page]);

  function load(query: string, next: number) {
    if (query === q && next === page) return;
    setLoading(true);
    setQuery(query);
    setPage(next);
  }

  return <div className={styles.fields}>
    <label>Find customer<input type="search" value={term} maxLength={120}
      onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); load(term.trim(), 1); } }}
      onChange={(event) => setTerm(event.target.value)} /></label>
    <button type="button" className="secondary" disabled={loading} onClick={() => load(term.trim(), 1)}>Find</button>
    <label>Customer<select required value={customer} onChange={(event) => {
      setSelected(result?.items.find((item) => item.id === event.target.value));
      onSelect(event.target.value);
    }}>
      <option value="">Select a customer</option>
      {!included && selected && <option value={selected.id}>{selected.name}</option>}
      {result?.items.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select></label>
    {page > 1 && <button type="button" className="secondary" disabled={loading} onClick={() => load(q, page - 1)}>Previous customers</button>}
    {result && page * result.pageSize < result.total && <button type="button" className="secondary" disabled={loading}
      onClick={() => load(q, page + 1)}>More customers</button>}
    {loading && <p role="status">Loading customers…</p>}{error && <p role="alert">{error}</p>}
    {!loading && !error && result?.items.length === 0 && <p>No customers match.</p>}
  </div>;
}

function AllocationEditor({ prefix, customer, amounts, setAmounts }: { prefix: string; customer: string;
  amounts: Record<string, string>; setAmounts: (amounts: Record<string, string>) => void }) {
  const [list, setList] = useState<Page<OpenInvoice> | null>(null);
  const [after, setAfter] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const abort = new AbortController();
    const query = new URLSearchParams({ customerId: customer, limit: "15", ...(after ? { after } : {}) });
    request(prefix + "/open-invoices?" + query, { signal: abort.signal })
      .then((next: Page<OpenInvoice>) => {
        setList((previous) => ({ items: after ? [...(previous?.items ?? []), ...next.items] : next.items, nextCursor: next.nextCursor }));
        setError("");
      }).catch((cause: Error) => { if (!abort.signal.aborted) setError(cause.message); })
      .finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [prefix, customer, after]);

  return <fieldset><legend>Apply to invoices</legend>
    {list?.items.map((invoice) => <div className={styles.fields} key={invoice.id}>
      <span>{invoice.number} · {rupees(invoice.balancePaise)} due</span>
      <label>{"Amount for " + invoice.number + " (₹)"}<input inputMode="decimal" pattern="[0-9]{1,13}(\.[0-9]{1,2})?"
        value={amounts[invoice.id] ?? ""} onChange={(event) => setAmounts({ ...amounts, [invoice.id]: event.target.value })} /></label>
      <button type="button" className="secondary" onClick={() => setAmounts({ ...amounts, [invoice.id]: rupeeInput(invoice.balancePaise) })}>Settle invoice</button>
    </div>)}
    {list?.nextCursor && <button className="secondary w-fit" type="button" disabled={loading}
      onClick={() => { setLoading(true); setAfter(list.nextCursor ?? ""); }}>More invoices</button>}
    {loading && <p role="status">Loading open invoices…</p>}{error && <p role="alert">{error}</p>}
    {!loading && !error && list?.items.length === 0 && <p>No open invoices for this customer.</p>}
  </fieldset>;
}

export function PaymentForms({ prefix, today, credit }: { prefix: string; today?: string; credit?: PaymentDetail }) {
  const router = useRouter();
  const [customer, setCustomer] = useState(credit?.customerId ?? "");
  const [method, setMethod] = useState<keyof typeof paymentMethods>("bank_transfer");
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const submit = usePaymentSubmit();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    try {
      const allocations = Object.entries(amounts).filter(([, raw]) => raw !== "")
        .map(([invoiceId, raw]) => ({ invoiceId, amountPaise: parseRupees(raw) }));
      if (allocations.some((item) => item.amountPaise === "0")) throw new Error("Enter positive allocations or leave the amount blank.");
      if (credit && allocations.length === 0) throw new Error("Enter an amount for at least one invoice.");
      const amountPaise = credit?.unallocatedPaise ?? parseRupees(fields.get("amount"));
      if (amountPaise === "0") throw new Error("Enter a positive payment amount.");
      const applied = allocations.reduce((sum, item) => sum + BigInt(item.amountPaise), BigInt(0));
      if (applied > BigInt(amountPaise)) throw new Error("Invoice allocations exceed the available amount.");
      const reference = String(fields.get("transactionReference") ?? "").trim();
      const result = await submit.post(credit ? prefix + "/" + credit.id + "/allocate" : prefix + "/record",
        credit ? { allocations } : { customerId: customer, method, receivedOn: fields.get("receivedOn"), amountPaise,
          ...(reference ? { transactionReference: reference } : {}), allocations }, credit ? "Credit allocated." : "Payment recorded.");
      if (!result) return;
      setAmounts({});
      if (!credit) router.push(paymentPath + "/" + result.id);
    } catch (cause) {
      submit.setError((cause as Error).message);
    }
  }

  return <details className={`surface ${styles.card}`}>
    <summary className="cursor-pointer font-semibold">{credit ? "Allocate available credit" : "Record payment"}</summary>
    <form className={`mt-4 ${styles.form}`} onSubmit={save}>
      {!credit && <>
        <CustomerPicker base={prefix.slice(0, -"/payments".length)} customer={customer}
          onSelect={(id) => { setCustomer(id); setAmounts({}); }} />
        <div className={styles.fields}>
          <label>Payment date<input name="receivedOn" type="date" required defaultValue={today} max={today} /></label>
          <label>Amount (₹)<input name="amount" inputMode="decimal" required pattern="[0-9]{1,13}(\.[0-9]{1,2})?" /></label>
          <label>Payment method<select value={method} onChange={(event) => setMethod(event.target.value as typeof method)}>
            {Object.entries(paymentMethods).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></label>
          <label>Transaction reference<input name="transactionReference" maxLength={160} required={method !== "cash" && method !== "other"} /></label>
        </div>
        <p className="text-muted">Any amount left after allocations becomes customer credit.</p>
      </>}
      {customer && <AllocationEditor key={customer} prefix={prefix} customer={customer} amounts={amounts} setAmounts={setAmounts} />}
      <Feedback {...submit} />
      <button className="primary w-fit" type="submit" disabled={submit.pending}>{credit ? "Confirm allocation" : "Confirm payment"}</button>
    </form>
  </details>;
}

export function EvidenceForm({ endpoint }: { endpoint: string }) {
  const submit = usePaymentSubmit();
  return <form className={styles.form} onSubmit={async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (await submit.post(endpoint + "/evidence", new FormData(form), "Evidence uploaded.")) form.reset();
  }}>
    <label className={styles.label}>Upload evidence (PDF, PNG or JPEG, up to 2 MB)
      <input name="file" type="file" accept="application/pdf,image/png,image/jpeg" required /></label>
    <Feedback {...submit} /><button className="secondary w-fit" disabled={submit.pending}>Upload evidence</button>
  </form>;
}

export function ReverseForm({ endpoint }: { endpoint: string }) {
  const router = useRouter();
  const submit = usePaymentSubmit();
  return <details className={`surface ${styles.card}`}>
    <summary className="cursor-pointer font-semibold">Reverse payment</summary>
    <form className={`mt-4 ${styles.form}`} onSubmit={async (event) => {
      event.preventDefault();
      const result = await submit.post<{ approvalRequestId: string }>(endpoint + "/reverse",
        { reason: new FormData(event.currentTarget).get("reason") }, "Reversal requested.");
      if (result) router.push("/workspace/approvals/" + result.approvalRequestId);
    }}>
      <p>Reversing this payment restores the allocated amounts to the linked invoices and removes any remaining credit.</p>
      <label className={styles.label}>Reversal reason<textarea name="reason" required maxLength={500} rows={3} /></label>
      <Feedback {...submit} /><button className="secondary w-fit" disabled={submit.pending}>Request reversal</button>
    </form>
  </details>;
}
