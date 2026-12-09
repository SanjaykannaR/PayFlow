"use client";

import Link from "next/link";
import { ArrowDownRight, Mail } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import type { Customer } from "../customers/customer-manager";
import { paymentMethods } from "../payments/payment-data";
import { displayDate, parseRupees, rupeeInput, rupees, statusLabel, type Dispute, type Invoice, type Payment } from "./receivables";
import { NewRequest } from "../approvals/approval-controls";
import { ExtractionBox, multipartInvoice, type ExtractionReview } from "./invoice-intake";
import { InvoiceStatusPills } from "./invoice-status-pills";
import styles from "./invoice-workspace.module.css";

export function InvoiceActions({ prefix, invoice, customers, editable, payments, disputes, dispute, disputeLinks,
  paymentNext, disputeNext, customerName, today }: {
  prefix: string; invoice: Invoice | null; customers: Customer[]; editable: boolean;
  payments: Payment[]; disputes: Dispute[]; dispute: Dispute | null;
  disputeLinks: Record<string, string>; paymentNext: string | null; disputeNext: string | null;
  customerName?: string; today: string;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [review, setReview] = useState<ExtractionReview | null>(null);
  const initialLines = invoice?.items.length || 1;
  const [rows, setRows] = useState(() => Array.from({ length: initialLines }, (_, index) => index));
  const nextRow = useRef(initialLines);
  const paymentKey = useRef<{ payload: string; key: string } | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<keyof typeof paymentMethods>("other");
  const suggestedDue = useRef("");
  const invoicePath = invoice ? `/invoices/${invoice.id}` : "/invoices";
  const outstanding = invoice?.status === "issued" && invoice.balancePaise !== "0";
  const activeDispute = invoice?.hasActiveDispute;
  const source = invoice ?? review?.suggestions;
  const suggestedCustomer = review?.suggestions.customerName?.trim().toLowerCase();
  const selectedCustomer = invoice?.customerId ?? (suggestedCustomer ? customers.find((customer) =>
    [customer.name, customer.companyName].some((name) => name?.trim().toLowerCase() === suggestedCustomer))?.id : undefined);

  function setSource(value: ExtractionReview | null) {
    setReview(value);
    const length = value?.suggestions.items?.length || 1;
    setRows(Array.from({ length }, (_, index) => index));
    nextRow.current = length;
    suggestedDue.current = "";
  }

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
        discountPaise: parseRupees(fields.get(`discount-${row}`) || "0"),
        gstRateBps: Number(parseRupees(fields.get(`gst-${row}`) || "0")),
        kind: fields.get(`kind-${row}`),
        taxCode: fields.get(`code-${row}`) || null,
      }));
    } catch (cause) {
      setError((cause as Error).message);
      return;
    }
    const terms = fields.get("paymentTermsDays");
    const body = { customerId: fields.get("customerId"), number: fields.get("number") || null, dueDate: fields.get("dueDate") || null,
      gstMode: fields.get("gstMode"), paymentTermsDays: terms ? Number(terms) : null, notes: fields.get("notes") || null,
      sellerGstin: fields.get("sellerGstin") || null, sellerAddress: fields.get("sellerAddress") || null,
      placeOfSupply: fields.get("placeOfSupply") || null, items };
    const attachment = fields.get("attachment");
    if (!invoice && (review || (attachment instanceof File && attachment.size))) {
      const upload = new FormData();
      if (review) {
        upload.set("file", review.file);
        upload.set("review", JSON.stringify({ approved: fields.has("verified"), proof: review.proof, invoice: body }));
      } else if (attachment instanceof File) {
        upload.set("file", attachment);
        upload.set("draft", JSON.stringify(body));
      }
      setPending(true);
      setError("");
      try {
        const result = await multipartInvoice(`${prefix}/invoices/${review ? "verified-extraction" : "with-document"}`, upload);
        router.replace(`/workspace/invoices?invoice=${result.id}`);
      } catch (cause) { setError((cause as Error).message); }
      finally { setPending(false); }
      return;
    }
    const result = await mutate(invoicePath, { method: invoice ? "PATCH" : "POST", body, success: "Draft saved." });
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
    const transactionReference = String(fields.get("transactionReference") ?? "").trim();
    const body = { amountPaise, receivedOn: fields.get("receivedOn"), customerId: invoice.customerId, method: paymentMethod,
      ...(transactionReference ? { transactionReference } : {}),
      allocations: [{ invoiceId: invoice.id, amountPaise }] };
    const payload = JSON.stringify(body);
    if (paymentKey.current?.payload !== payload) paymentKey.current = { payload, key: crypto.randomUUID() };
    const result = await mutate("/payments/record", { body, key: paymentKey.current.key, success: "Payment recorded." });
    if (result) {
      paymentKey.current = null;
      form.reset();
      setPaymentMethod("other");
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
    <section className={`surface @container ${styles.invoiceDetail}`}>
      <div className={styles.detailHeader}>
        <div><h2>{invoice?.number ?? "New invoice"}</h2>{customerName && invoice && <p>
          <Link className="text-brand-hover hover:underline" href={`/workspace/customers/${invoice.customerId}`}>{customerName}</Link>
        </p>}</div>
        {invoice && <InvoiceStatusPills invoice={invoice} />}
      </div>
      {invoice && <dl className={styles.amounts}>
        <div><dt>Invoice total</dt><dd>{rupees(invoice.totalPaise)}</dd></div>
        <div><dt>GST</dt><dd>{rupees(invoice.taxPaise)}</dd></div>
        <div><dt>Paid</dt><dd>{rupees(invoice.paidPaise)}</dd></div>
        <div><dt>Outstanding</dt><dd>{invoice.status === "draft" ? "—" : rupees(invoice.balancePaise)}</dd></div>
        <div><dt>Issue date</dt><dd>{invoice.issuedAt ? displayDate(invoice.issuedAt.slice(0, 10)) : "Not issued"}</dd></div>
        <div><dt>Due date</dt><dd><time dateTime={invoice.dueDate}>{displayDate(invoice.dueDate)}</time></dd></div>
      </dl>}
      {invoice?.risk && <p className="text-sm text-muted">{invoice.risk.level} risk · {invoice.risk.score}/100
        {invoice.risk.reasons.length ? ` · ${invoice.risk.reasons.join(" · ")}` : ""}</p>}
      {invoice?.notes && invoice.status !== "draft" && <p className="whitespace-pre-line text-sm text-muted">{invoice.notes}</p>}
      {editable && outstanding && <div className="flex flex-wrap gap-2">
        <a className="primary" href="#record-payment"><ArrowDownRight size={16} aria-hidden="true" />Record payment</a>
        <a className="secondary" href="#invoice-reminders"><Mail size={16} aria-hidden="true" />Payment reminders</a>
      </div>}
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {editable && !invoice && <ExtractionBox prefix={prefix} reviewing={!!review} onReview={setSource} onReset={() => setSource(null)} />}
      {review?.suggestions.customerName && <p className="text-sm text-muted">Customer identified in source: {review.suggestions.customerName}</p>}
      {editable && (!invoice || invoice.status === "draft") && (
        customers.length ? <form key={review?.proof ?? "draft"} className="grid gap-4" onSubmit={save} aria-label="Invoice draft">
          <div className="grid gap-3 @lg:grid-cols-3">
            <label>Customer<select name="customerId" required defaultValue={customers.some(({ id }) => id === selectedCustomer) ? selectedCustomer : ""}
              onChange={(event) => {
                if (invoice) return;
                const due = event.currentTarget.form?.elements.namedItem("dueDate");
                const days = customers.find(({ id }) => id === event.currentTarget.value)?.paymentTermsDays;
                const terms = event.currentTarget.form?.elements.namedItem("paymentTermsDays");
                if (terms instanceof HTMLInputElement) terms.placeholder = days == null ? "Optional" : `${days} customer default`;
                if (!(due instanceof HTMLInputElement) || (due.value && due.value !== suggestedDue.current)) return;
                suggestedDue.current = days == null ? "" : new Date(Date.parse(today) + days * 86_400_000).toISOString().slice(0, 10);
                due.value = suggestedDue.current;
              }}>
              <option value="" disabled>Select a customer</option>
              {customers.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select></label>
            <label>Invoice number<input name="number" maxLength={48} placeholder="Generated if left blank" defaultValue={source?.number} /></label>
            <label>Due date<input name="dueDate" type="date" defaultValue={source?.dueDate} /></label>
            <label>Payment terms (days)<input name="paymentTermsDays" type="number" min={0} max={365} placeholder="Use customer terms"
              defaultValue={invoice?.paymentTermsDays ?? ""} /></label>
            <label>GST treatment<select name="gstMode" defaultValue={source?.gstMode ?? "none"}>
              <option value="none">No GST</option><option value="intra">CGST and SGST</option>
              <option value="union">CGST and UTGST</option><option value="inter">IGST</option>
            </select></label>
            <label>Place of supply<input name="placeOfSupply" maxLength={120} defaultValue={invoice?.placeOfSupply ?? ""} /></label>
            <label>Seller GSTIN<input name="sellerGstin" maxLength={15} defaultValue={invoice?.sellerGstin ?? ""} /></label>
            <label className="@lg:col-span-2">Seller address<textarea name="sellerAddress" maxLength={650} rows={2}
              defaultValue={invoice?.sellerAddress ?? ""} /></label>
          </div>
          <fieldset className="grid gap-3">
            <legend className="mb-2 font-medium">Line items</legend>
            {rows.map((row) => <div key={row} className="grid grid-cols-2 items-end gap-3 rounded-xl border border-line p-3 @lg:grid-cols-4">
              <label className="col-span-2">Description<input name={`description-${row}`} maxLength={240} defaultValue={source?.items?.[row]?.description} required /></label>
              <label>Type<select name={`kind-${row}`} defaultValue={source?.items?.[row]?.kind ?? "product"}>
                <option value="product">Product</option><option value="service">Service</option></select></label>
              <label>HSN/SAC<input name={`code-${row}`} inputMode="numeric" maxLength={8} defaultValue={source?.items?.[row]?.taxCode ?? ""} /></label>
              <label>Quantity<input name={`quantity-${row}`} type="number" min={1} max={100000} defaultValue={source?.items?.[row]?.quantity ?? 1} required /></label>
              <label>Unit price (₹)<input name={`price-${row}`} inputMode="decimal" defaultValue={rupeeInput(source?.items?.[row]?.unitPricePaise)} required /></label>
              <label>Discount (₹)<input name={`discount-${row}`} inputMode="decimal" defaultValue={rupeeInput(source?.items?.[row]?.discountPaise)} /></label>
              <label>GST rate (%)<input name={`gst-${row}`} type="number" min={0} max={40} step="0.01"
                defaultValue={source?.items?.[row]?.gstRateBps != null ? source.items[row].gstRateBps / 100 : ""} /></label>
              <button type="button" disabled={pending || rows.length === 1} className="pb-2 text-left text-blue-800"
                onClick={() => setRows(rows.filter((item) => item !== row))}>Remove</button>
            </div>)}
          </fieldset>
          <label>Invoice notes<textarea name="notes" rows={3} maxLength={2000} defaultValue={invoice?.notes ?? ""} /></label>
          {!invoice && !review && <label>Attachment (optional)<input type="file" name="attachment" accept=".pdf,.png,.jpg,.jpeg" /></label>}
          {review && <label className="flex items-center gap-2">
            <input type="checkbox" required name="verified" className="m-0 w-auto" />I verified the invoice fields against the source document
          </label>}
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
      {invoice && (invoice.status !== "draft" || !editable) && <section className={styles.detailSection}>
        <h3>Line items</h3>
        <ul className={styles.lineItems}>
          {invoice.items.map((item, index) => <li key={index}>
            <div><strong>{item.description}</strong><p>{item.kind} · {item.quantity} × {rupees(item.unitPricePaise)}
              {item.taxCode ? ` · ${item.taxCode}` : ""}</p>
            <p>Discount {rupees(item.discountPaise)} · GST {item.gstRateBps / 100}% ({rupees(item.taxPaise)})</p></div>
            <span>{rupees(item.totalPaise)}</span>
          </li>)}
        </ul>
      </section>}

      {invoice?.issuedAt && <>
        <section className={styles.detailSection}>
          <h3>Payment allocation history</h3>
          {payments.length ? <ul className="grid gap-2">
            {payments.map((payment) => <li key={payment.id}><Link href={`/workspace/payments/${payment.id}`}>{displayDate(payment.receivedOn)}</Link>
              {" · "}{rupees(payment.allocatedPaise ?? payment.amountPaise)} {payment.status === "reversed" ? "reversed" : "allocated"}
              {payment.allocatedPaise && payment.allocatedPaise !== payment.amountPaise && ` · ${rupees(payment.amountPaise)} receipt total`}</li>)}
          </ul> : <p className="text-muted">No payments recorded for this invoice.</p>}
          {paymentNext && <Link href={paymentNext} className="text-blue-800 underline">Next payments</Link>}
          {editable && outstanding && <form id="record-payment" className={styles.actionForm} onSubmit={recordPayment}>
            <label>Received on<input name="receivedOn" type="date" max={today} required /></label>
            <label>Amount (₹)<input name="amount" inputMode="decimal" required /></label>
            <label>Payment method<select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value as typeof paymentMethod)}>
              {Object.entries(paymentMethods).map(([method, label]) => <option key={method} value={method}>{label}</option>)}
            </select></label>
            <label>Transaction reference<input name="transactionReference" maxLength={160}
              required={paymentMethod !== "cash" && paymentMethod !== "other"} /></label>
            <button className="primary" disabled={pending}>Record payment</button>
          </form>}
        </section>
        <section className={styles.detailSection} id="disputes">
          <h3>Disputes</h3>
          {disputes.length ? <ul className="grid gap-2">
            {disputes.map((item) => <li key={item.id}>
              <Link href={disputeLinks[item.id]} className="text-blue-800 underline">{item.reason} · {statusLabel[item.status]}</Link>
              {" · "}<Link href={"/workspace/disputes/" + item.id} className="text-blue-800 underline">Open case</Link>
            </li>)}
          </ul> : <p className="text-muted">No disputes recorded for this invoice.</p>}
          {disputeNext && <Link href={disputeNext} className="text-blue-800 underline">Next disputes</Link>}
          {editable && outstanding && !activeDispute && <Link href={"/workspace/disputes?invoice=" + invoice.id + "#new-case"}
            className="text-blue-800 underline">Open a categorized or partial dispute</Link>}
          {editable && outstanding && !activeDispute && <form className="grid max-w-lg gap-3" onSubmit={openDispute}>
            <label>Reason<input name="reason" maxLength={1000} required /></label>
            <button className="secondary justify-self-start" disabled={pending}>Open dispute</button>
          </form>}
          {dispute && <div className="grid gap-3 rounded-md border border-slate-200 p-4">
            {editable && outstanding && (dispute.status === "open" || dispute.status === "in_review") &&
              <NewRequest endpoint={prefix + "/approval-requests"} resourceId={dispute.id} type="dispute_escalation" />}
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
