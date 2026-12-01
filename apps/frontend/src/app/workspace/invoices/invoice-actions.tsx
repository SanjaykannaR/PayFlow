"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import type { Customer } from "../customers/customer-manager";
import { parseRupees, rupeeInput, rupees, statusLabel, type Dispute, type Invoice, type Payment } from "./receivables";

export function InvoiceActions({ prefix, invoice, customers, editable, payments, disputes, dispute, disputeLinks,
  paymentNext, disputeNext }: {
  prefix: string; invoice: Invoice | null; customers: Customer[]; editable: boolean;
  payments: Payment[]; disputes: Dispute[]; dispute: Dispute | null;
  disputeLinks: Record<string, string>; paymentNext: string | null; disputeNext: string | null;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const initialLines = invoice?.items.length || 1;
  const [rows, setRows] = useState(() => Array.from({ length: initialLines }, (_, index) => index));
  const nextRow = useRef(initialLines);
  const paymentKey = useRef<{ payload: string; key: string } | null>(null);
  const invoicePath = invoice ? `/invoices/${invoice.id}` : "/invoices";
  const outstanding = invoice?.status === "issued" && invoice.balancePaise !== "0";
  const activeDispute = disputes.some(({ status }) => status === "open" || status === "in_review");

  async function mutate(path: string, options: {
    body?: object; method?: "POST" | "PATCH"; key?: string; success: string;
  }) {
    setPending(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(prefix + path, {
        method: options.method ?? "POST",
        headers: { ...(options.body ? { "Content-Type": "application/json" } : {}),
          ...(options.key ? { "Idempotency-Key": options.key } : {}) },
        body: options.body ? JSON.stringify(options.body) : undefined,
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.message ?? "The request failed. Try again.");
      setNotice(options.success);
      return result;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The request failed. Try again.");
      return null;
    } finally {
      setPending(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    let items;
    try {
      items = rows.map((row) => ({
        description: fields.get(`description-${row}`),
        quantity: Number(fields.get(`quantity-${row}`)),
        unitPricePaise: parseRupees(fields.get(`price-${row}`)),
      }));
    } catch (cause) {
      setError((cause as Error).message);
      return;
    }
    const result = await mutate(invoicePath, { method: invoice ? "PATCH" : "POST",
      body: { customerId: fields.get("customerId"), number: fields.get("number"), dueDate: fields.get("dueDate"), items },
      success: "Draft saved." });
    if (!result) return;
    if (invoice) router.refresh();
    else router.replace(`/workspace/invoices?invoice=${result.id}`);
  }

  async function recordPayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!invoice) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    let amountPaise;
    try { amountPaise = parseRupees(fields.get("amount")); }
    catch (cause) { setError((cause as Error).message); return; }
    const body = { amountPaise, receivedOn: fields.get("receivedOn"),
      allocations: [{ invoiceId: invoice.id, amountPaise }] };
    const payload = JSON.stringify(body);
    if (paymentKey.current?.payload !== payload) paymentKey.current = { payload, key: crypto.randomUUID() };
    const result = await mutate("/payments/record", { body, key: paymentKey.current.key, success: "Payment recorded." });
    if (result) {
      paymentKey.current = null;
      form.reset();
      router.refresh();
    }
  }

  async function openDispute(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!invoice) return;
    const form = event.currentTarget;
    const result = await mutate("/disputes", { body: { invoiceId: invoice.id, reason: new FormData(form).get("reason") },
      success: "Dispute opened." });
    if (result) { form.reset(); router.refresh(); }
  }

  async function transition(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dispute) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const result = await mutate(`/disputes/${dispute.id}/transition`, {
      body: { status: fields.get("status"), note: fields.get("note") }, success: "Dispute updated.",
    });
    if (result) { form.reset(); router.refresh(); }
  }

  return (
    <section className="grid gap-6 rounded-md border border-slate-200 p-4 sm:p-6">
      <div>
        <h2 className="text-2xl font-semibold">{invoice?.number ?? "New invoice"}</h2>
        {invoice && <p className="mt-2 text-sm text-slate-700">
          Total {rupees(invoice.totalPaise)} · Balance {rupees(invoice.balancePaise)}
        </p>}
      </div>
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {editable && (!invoice || invoice.status === "draft") && (
        customers.length ? <form className="grid gap-4" onSubmit={save}>
          <div className="grid gap-3 sm:grid-cols-3">
            <label>Customer<select name="customerId" required defaultValue={invoice?.customerId ?? ""}>
              <option value="" disabled>Select a customer</option>
              {customers.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select></label>
            <label>Invoice number<input name="number" maxLength={48} defaultValue={invoice?.number} required /></label>
            <label>Due date<input name="dueDate" type="date" defaultValue={invoice?.dueDate} required /></label>
          </div>
          <fieldset className="grid gap-3">
            <legend className="mb-2 font-medium">Line items</legend>
            {rows.map((row) => <div key={row} className="grid items-end gap-3 sm:grid-cols-[2fr_1fr_1fr_auto]">
              <label>Description<input name={`description-${row}`} maxLength={240} defaultValue={invoice?.items[row]?.description} required /></label>
              <label>Quantity<input name={`quantity-${row}`} type="number" min={1} max={100000} defaultValue={invoice?.items[row]?.quantity ?? 1} required /></label>
              <label>Unit price (₹)<input name={`price-${row}`} inputMode="decimal" defaultValue={rupeeInput(invoice?.items[row]?.unitPricePaise)} required /></label>
              <button type="button" disabled={pending || rows.length === 1} className="pb-2 text-left text-blue-800"
                onClick={() => setRows(rows.filter((item) => item !== row))}>Remove</button>
            </div>)}
          </fieldset>
          <div className="flex flex-wrap gap-3">
            <button type="button" disabled={pending || rows.length >= 100} className="text-blue-800 underline"
              onClick={() => { setRows([...rows, nextRow.current]); nextRow.current += 1; }}>Add line item</button>
            <button className="primary" disabled={pending}>Save draft</button>
          </div>
        </form> : <p>Add a customer before creating an invoice. <Link href="/workspace/customers" className="text-blue-800 underline">Customers</Link></p>
      )}
      {invoice?.status === "draft" && editable && <form className="flex flex-wrap items-center gap-3"
        onSubmit={async (event) => {
          event.preventDefault();
          if (await mutate(`${invoicePath}/issue`, { success: "Invoice issued." })) router.refresh();
        }}>
        <label className="flex items-center gap-2">
          <input type="checkbox" required className="m-0 w-auto" /> Confirm issuance of the saved draft
        </label>
        <button className="primary" disabled={pending}>Issue invoice</button>
      </form>}
      {invoice && (invoice.status === "issued" || !editable) && <ul className="grid gap-2">
        {invoice.items.map((item, index) => <li key={index} className="flex flex-wrap justify-between gap-2">
          <span>{item.description} · {item.quantity} × {rupees(item.unitPricePaise)}</span>
          <span>{rupees(item.totalPaise)}</span>
        </li>)}
      </ul>}

      {invoice?.status === "issued" && <>
        <section className="grid gap-3 border-t border-slate-200 pt-4">
          <h3 className="text-xl font-semibold">Payments</h3>
          {payments.length ? <ul className="grid gap-2">
            {payments.map((payment) => <li key={payment.id}>{payment.receivedOn} · {rupees(payment.amountPaise)} payment total</li>)}
          </ul> : <p>No payments recorded for this invoice.</p>}
          {paymentNext && <Link href={paymentNext} className="text-blue-800 underline">Next payments</Link>}
          {editable && outstanding && <form className="flex flex-wrap items-end gap-3" onSubmit={recordPayment}>
            <label>Received on<input name="receivedOn" type="date" required /></label>
            <label>Amount (₹)<input name="amount" inputMode="decimal" required /></label>
            <button className="primary" disabled={pending}>Record payment</button>
          </form>}
        </section>
        <section className="grid gap-3 border-t border-slate-200 pt-4">
          <h3 className="text-xl font-semibold">Disputes</h3>
          {disputes.length ? <ul className="grid gap-2">
            {disputes.map((item) => <li key={item.id}>
              <Link href={disputeLinks[item.id]} className="text-blue-800 underline">{item.reason} · {statusLabel[item.status]}</Link>
            </li>)}
          </ul> : <p>No disputes recorded for this invoice.</p>}
          {disputeNext && <Link href={disputeNext} className="text-blue-800 underline">Next disputes</Link>}
          {editable && outstanding && !activeDispute && <form className="grid max-w-lg gap-3" onSubmit={openDispute}>
            <label>Reason<input name="reason" maxLength={1000} required /></label>
            <button className="primary justify-self-start" disabled={pending}>Open dispute</button>
          </form>}
          {dispute && <div className="grid gap-3 rounded-md border border-slate-200 p-4">
            <h4 className="font-semibold">Dispute history · {statusLabel[dispute.status]}</h4>
            <ol className="grid gap-2">
              {dispute.history.map((entry) => <li key={entry.sequence}>
                {entry.createdAt.slice(0, 10)} · {statusLabel[entry.toStatus]}{entry.note && <p className="text-sm">{entry.note}</p>}
              </li>)}
            </ol>
            {editable && (dispute.status === "open" || dispute.status === "in_review") &&
              <form className="grid max-w-lg gap-3" onSubmit={transition}>
                <label>Next status<select name="status">
                  {dispute.status === "open" ? <option value="in_review">In review</option> : <option value="resolved">Resolved</option>}
                  <option value="rejected">Rejected</option>
                </select></label>
                <label>Note<input name="note" maxLength={1000} required /></label>
                <button className="primary justify-self-start" disabled={pending}>Update dispute</button>
              </form>}
          </div>}
        </section>
      </>}
    </section>
  );
}
