"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { displayDate, parseRupees, rupeeInput, rupees, type Page } from "../invoices/receivables";
import { api, statuses, type Detail, type Target } from "./reconciliation-data";
import styles from "./reconciliation.module.css";

const emptyPage: Page<Target> = { items: [], nextCursor: null };
const historyLabels: Record<string, string> = {
  matched: "Matched", unmatched: "Unmatched", rejected: "Suggestion rejected",
  excluded: "Excluded", restored: "Restored to unmatched", note: "Note added",
};
type Submit = (body: object) => Promise<void>;

function ManualMatch({ bank, endpoint, submit, disabled }: { bank: Detail; endpoint: string; submit: Submit; disabled: boolean }) {
  const [kind, setKind] = useState<"invoice" | "payment">("invoice");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Page<Target>>(emptyPage);
  const [found, setFound] = useState(false);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<{ invoice: Target; amount: string }[]>([]);
  const [search, setSearch] = useState("");
  const [resultKind, setResultKind] = useState<typeof kind>("invoice");

  async function find(kindToFind: typeof kind, searchText: string, after?: string) {
    const params = new URLSearchParams({ kind: kindToFind, limit: "10" });
    if (searchText) params.set("q", searchText);
    if (after) params.set("after", after);
    setSearching(true);
    setError("");
    try {
      setResults(await api<Page<Target>>(endpoint + "/targets?" + params));
      setSearch(searchText);
      setResultKind(kindToFind);
      setFound(true);
    } catch (cause) { setError((cause as Error).message); }
    finally { setSearching(false); }
  }

  function add(invoice: Target) {
    const other = selected.find((item) => item.invoice.customerId !== invoice.customerId);
    if (other) { setError("Choose invoices for the same customer."); return; }
    const remainder = BigInt(bank.amountPaise) - selected.reduce((sum, item) => {
      try { return sum + BigInt(parseRupees(item.amount)); } catch { return sum; }
    }, BigInt(0));
    const balance = BigInt(invoice.amountPaise);
    const suggested = remainder < balance ? remainder : balance;
    setSelected([...selected, { invoice, amount: suggested > BigInt(0) ? rupeeInput(String(suggested)) : "" }]);
    setError("");
  }

  async function allocate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    try {
      const allocations = selected.map(({ invoice, amount }) => {
        const amountPaise = parseRupees(amount);
        if (amountPaise === "0" || BigInt(amountPaise) > BigInt(invoice.amountPaise)) {
          throw new Error("Enter an amount within each invoice balance.");
        }
        return { invoiceId: invoice.id, amountPaise };
      });
      if (allocations.reduce((sum, item) => sum + BigInt(item.amountPaise), BigInt(0)) !== BigInt(bank.amountPaise)) {
        throw new Error("Allocations must add up to " + rupees(bank.amountPaise) + ".");
      }
      await submit({ kind: "allocate", allocations });
    } catch (cause) { setError((cause as Error).message); }
  }

  return <details className={styles.match}><summary className="cursor-pointer font-semibold">Manual match or split allocation</summary>
    <form className={`mt-2 ${styles.fields}`} onSubmit={(event) => { event.preventDefault(); void find(kind, query.trim()); }}>
      <label>Match against<select value={kind} onChange={(event) => setKind(event.target.value as typeof kind)}>
        <option value="invoice">Open invoices</option><option value="payment">Existing payments</option>
      </select></label>
      <label>Search targets<input type="search" maxLength={160} value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      <button className="secondary" disabled={disabled || searching}>Find targets</button>
    </form>
    {found && <ul className={styles.stack}>{results.items.map((target) => <li key={target.id} className={styles.heading}>
      <span><strong>{target.label}</strong> · {target.customer} · {rupees(target.amountPaise)} · {displayDate(target.date)}</span>
      {resultKind === "invoice"
        ? <button type="button" className="secondary" disabled={disabled || selected.some((item) => item.invoice.id === target.id)}
          onClick={() => add(target)}>Add invoice</button>
        : <button type="button" className="primary" disabled={disabled}
          onClick={() => void submit({ kind: "link", paymentId: target.id })}>Confirm payment link</button>}
    </li>)}</ul>}
    {found && !results.items.length && <p>No eligible targets match.</p>}
    {results.nextCursor && <button type="button" className="secondary w-fit" disabled={searching || disabled}
      onClick={() => void find(resultKind, search, results.nextCursor ?? undefined)}>More targets</button>}
    {selected.length > 0 && <form onSubmit={allocate} className={styles.stack}>
      <p>Allocate {rupees(bank.amountPaise)} across the selected invoices.</p>
      {selected.map(({ invoice, amount }, index) => <div className={styles.fields} key={invoice.id}>
        <label>{"Amount for " + invoice.label + " (₹)"}<input inputMode="decimal" required value={amount}
          pattern="[0-9]{1,13}(\.[0-9]{1,2})?" onChange={(event) => setSelected(selected.map((item, position) =>
            position === index ? { ...item, amount: event.target.value } : item))} /></label>
        <button className="secondary" type="button" onClick={() => setSelected(selected.filter((item) => item.invoice.id !== invoice.id))}>Remove {invoice.label}</button>
      </div>)}
      <button className="primary w-fit" disabled={disabled}>Confirm allocation</button>
    </form>}
    {searching && <p role="status">Searching…</p>}{error && <p role="alert">{error}</p>}
  </details>;
}

export function MatchReview({ bank, endpoint, canManage, canReverse, onChange, onSelect }: {
  bank: Detail; endpoint: string; canManage: boolean; canReverse: boolean; onChange: (detail: Detail) => void; onSelect: (id: string) => void;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const retry = useRef<{ payload: string; key: string } | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [noteKind, setNoteKind] = useState("note");
  const [history, setHistory] = useState(bank.history);
  const [before, setBefore] = useState(bank.nextBefore);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const openCredit = bank.status === "unmatched" && BigInt(bank.amountPaise) > BigInt(0);

  async function submit(body: object) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    const payload = JSON.stringify(body);
    if (retry.current?.payload !== payload) retry.current = { payload, key: crypto.randomUUID() };
    try {
      const updated = await api<Detail | { approvalRequestId: string }>(endpoint + "/actions", { method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": retry.current.key }, body: payload });
      retry.current = null;
      if ("approvalRequestId" in updated) {
        router.push("/workspace/approvals/" + updated.approvalRequestId);
        router.refresh();
      } else onChange(updated);
    } catch (cause) { setError((cause as Error).message); }
    finally { busy.current = false; setPending(false); }
  }

  async function olderHistory() {
    setLoadingHistory(true);
    setError("");
    try {
      const previous = await api<Detail>(endpoint + "?before=" + before);
      setHistory([...history, ...previous.history]);
      setBefore(previous.nextBefore);
    } catch (cause) { setError((cause as Error).message); }
    finally { setLoadingHistory(false); }
  }

  return <section className={`surface ${styles.card} ${styles.stack}`} aria-label="Transaction review">
    <div className={styles.heading}><h2>Transaction review</h2><span className="status-tag">{statuses[bank.status]}</span></div>
    <div><strong>{rupees(bank.amountPaise)}</strong> · {displayDate(bank.postedOn)} · {bank.source}</div>
    {bank.reference && <p>Reference {bank.reference}</p>}
    {bank.description && <p>{bank.description}</p>}
    {bank.paymentId && <Link className="secondary w-fit" href={"/workspace/payments/" + bank.paymentId}>Open matched payment</Link>}
    {bank.duplicateOf && <button type="button" className="secondary w-fit" onClick={() => onSelect(bank.duplicateOf!)}>Review original row</button>}
    {openCredit && <>
      <h3>Suggested matches</h3>
      {bank.suggestions.length === 0 && <p>No current suggestions. Search for a match manually.</p>}
      <ol className={styles.stack}>{bank.suggestions.map((item) => <li className={styles.match} key={item.id}>
        <div className={styles.heading}><strong>{item.label}</strong><span className={styles.score}>{item.score}/100 confidence</span></div>
        <p>{item.customer} · {item.kind === "link" ? "Link existing payment" : "Record and allocate payment"}</p>
        {item.breakdown?.map((part) => <p key={part.invoiceId}>{part.label} · {rupees(part.amountPaise)}</p>)}
        <ul className={styles.reasons}>{item.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
        {item.paymentId && <Link href={"/workspace/payments/" + item.paymentId}>View payment</Link>}
        {canManage && <div className={styles.actions}>
          <button className="primary" type="button" disabled={pending} onClick={() => void submit({ kind: "confirm", suggestionId: item.id })}>Request match approval</button>
          <button className="secondary" type="button" disabled={pending} onClick={() => void submit({ kind: "reject", suggestionId: item.id })}>Reject suggestion</button>
        </div>}
      </li>)}</ol>
      {canManage && <ManualMatch bank={bank} endpoint={endpoint} submit={submit} disabled={pending} />}
    </>}
    {canManage && <form className={styles.stack} onSubmit={(event) => { event.preventDefault(); void submit({ kind: noteKind, note }); }}>
      <div className={styles.fields}>
        <label>Review action<select value={noteKind} onChange={(event) => setNoteKind(event.target.value)}>
          <option value="note">Add note</option>
          {bank.status === "unmatched" && <option value="exclude">Exclude transaction</option>}
          {bank.status === "excluded" && <option value="restore">Restore to unmatched</option>}
          {bank.status === "matched" && (canReverse || !bank.createdPayment) && <option value="unmatch">Unmatch payment</option>}
        </select></label>
        <label>{noteKind === "note" ? "Note" : "Reason"}<textarea value={note} required maxLength={500} rows={2}
          onChange={(event) => setNote(event.target.value)} /></label>
      </div>
      {noteKind === "unmatch" && <p>{bank.createdPayment ? "Unmatching reverses the receipt and restores invoice balances." : "Unmatching removes the bank link and keeps the existing payment."}</p>}
      <button type="submit" className="secondary w-fit" disabled={pending}>{noteKind === "note" ? "Save note" :
        noteKind === "unmatch" && bank.createdPayment ? "Request unmatch approval" : "Confirm " + noteKind}</button>
    </form>}
    {pending && <p role="status">Saving transaction…</p>}{error && <p role="alert">{error}</p>}
    <h3>Reconciliation history</h3>
    <p className="text-muted">Imported by {bank.import.actor ?? bank.import.actorId} · {displayDate(bank.import.createdAt.slice(0, 10))} · CSV record {bank.rowNumber}</p>
    {history.length > 0 && <ol className={styles.history}>{history.map((entry) => <li key={entry.sequence}>
      <strong>{historyLabels[entry.kind] ?? entry.kind}</strong> · {entry.actor ?? entry.actorId} · <time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString("en-IN", { timeZone: "UTC" })} UTC</time>
      {entry.note && <p>{entry.note}</p>}
      {entry.paymentId && <Link href={"/workspace/payments/" + entry.paymentId}>View related payment</Link>}
    </li>)}</ol>}
    {before && <button type="button" className="secondary w-fit" disabled={loadingHistory} onClick={() => void olderHistory()}>Older history</button>}
  </section>;
}
