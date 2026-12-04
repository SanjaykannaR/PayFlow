"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { Download, Upload } from "lucide-react";
import { Feedback, useCustomerMutation } from "../customers/customer-manager";
import { displayDate, parseRupees, rupees, type Invoice, type InvoiceEvent, type Page, type Recurrence } from "./receivables";
import { multipartInvoice } from "./invoice-intake";

const panel = "surface grid min-w-0 gap-3 p-4 sm:p-5";

export function InvoiceDocuments({ route, invoice, editable }: { route: string; invoice: Invoice; editable: boolean }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState({ error: "", notice: "" });
  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const file = data.get("file");
    if (!(file instanceof File) || !file.size || file.size > 2 * 1024 * 1024) {
      setFeedback({ error: "Choose a PDF, PNG, or JPEG up to 2 MB.", notice: "" });
      return;
    }
    setPending(true);
    setFeedback({ error: "", notice: "" });
    try {
      await multipartInvoice(`${route}/documents`, data);
      form.reset();
      setFeedback({ error: "", notice: "Invoice document saved." });
      router.refresh();
    } catch (error) { setFeedback({ error: (error as Error).message, notice: "" }); }
    finally { setPending(false); }
  }
  return <section className={panel} aria-labelledby="invoice-documents-title">
    <h2 id="invoice-documents-title" className="font-semibold">Documents</h2>
    <div className="flex flex-wrap items-center gap-2">
      <a href={`${route}/pdf`} target="_blank" rel="noopener" className="secondary">Preview invoice PDF</a>
      <a href={`${route}/pdf?download=1`} className="secondary"><Download size={15} aria-hidden="true" />Download invoice PDF</a>
    </div>
    {invoice.documents.length ? <ul className="grid gap-2 text-sm">{invoice.documents.map((doc) =>
      <li key={doc.id} className="flex flex-wrap justify-between gap-2 border-b border-line pb-2">
        <a href={`${route}/documents/${doc.id}`} className="break-all font-semibold text-brand-hover underline">{doc.name}</a>
        <span className="text-muted">{Math.max(1, Math.ceil(doc.size / 1024))} KB · {displayDate(doc.createdAt.slice(0, 10))}</span>
      </li>)}</ul> : <p className="text-sm text-muted">No source documents or attachments.</p>}
    {editable && <form className="flex flex-wrap items-end gap-2" onSubmit={upload} aria-label="Attach invoice document">
      <label className="text-sm">PDF or image<input type="file" name="file" accept=".pdf,.png,.jpg,.jpeg" required /></label>
      <button type="submit" className="secondary" disabled={pending}><Upload size={15} aria-hidden="true" />{pending ? "Uploading…" : "Attach file"}</button>
    </form>}
    <Feedback {...feedback} />
  </section>;
}

export function InvoiceAdjustments({ route, invoice, editable }: { route: string; invoice: Invoice; editable: boolean }) {
  const router = useRouter();
  const credit = useCustomerMutation();
  const close = useCustomerMutation();
  const creditKey = useRef<{ payload: string; id: string } | null>(null);
  const open = invoice.status === "issued" && invoice.balancePaise !== "0" && !invoice.hasActiveDispute;
  const canCancel = invoice.status === "draft" || (open && invoice.balancePaise === invoice.totalPaise);
  async function note(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    try {
      const body = { amountPaise: parseRupees(values.get("amount")), taxPaise: parseRupees(values.get("tax") || "0"), reason: values.get("reason") };
      const payload = JSON.stringify(body);
      if (creditKey.current?.payload !== payload) creditKey.current = { payload, id: crypto.randomUUID() };
      const result = await credit.submit(`${route}/credit-notes`, "POST", body, "Credit note issued.", {
        "Idempotency-Key": creditKey.current.id,
      });
      if (result.ok) { creditKey.current = null; form.reset(); router.refresh(); }
    } catch (error) { credit.setError((error as Error).message); }
  }
  async function closeInvoice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const result = await close.submit(`${route}/close`, "POST", { status: values.get("status"), reason: values.get("reason") }, "Invoice closed.");
    if (result.ok) router.refresh();
  }
  return <section className={panel} aria-labelledby="invoice-adjustments-title">
    <h2 id="invoice-adjustments-title" className="font-semibold">Credits and closure</h2>
    {invoice.credits.length ? <ul className="grid gap-2">{invoice.credits.map((entry) => <li key={entry.id}
      className="flex flex-wrap justify-between gap-2 border-b border-line pb-2 text-sm">
      <div><strong>{entry.number}</strong><p className="text-muted">{entry.reason} · {displayDate(entry.createdAt.slice(0, 10))}</p></div>
      <div className="text-right"><strong>{rupees(entry.amountPaise)}</strong><p className="text-muted">GST {rupees(entry.taxPaise)}</p></div>
    </li>)}</ul> : <p className="text-sm text-muted">No credit notes recorded.</p>}
    {invoice.closureReason && <p className="text-sm text-muted">{invoice.closureReason} · {displayDate(invoice.closedAt!.slice(0, 10))}</p>}
    {editable && open && <details>
      <summary className="w-fit font-semibold text-brand-hover">Issue credit note</summary>
      <form className="mt-3 grid max-w-xl gap-3 text-sm" onSubmit={note} aria-label="Issue credit note">
        <div className="grid gap-2 sm:grid-cols-2">
          <label>Credit amount (₹)<input name="amount" inputMode="decimal" required /></label>
          <label>GST included in credit (₹)<input name="tax" inputMode="decimal" defaultValue="0" /></label>
        </div>
        <label>Credit reason<textarea name="reason" required maxLength={500} /></label>
        <button className="primary w-fit" disabled={credit.pending}>Save credit note</button><Feedback error={credit.error} notice={credit.notice} />
      </form>
    </details>}
    {editable && (canCancel || open) && <details>
      <summary className="w-fit font-semibold text-brand-hover">Close invoice</summary>
      <form className="mt-3 grid max-w-xl gap-3 text-sm" onSubmit={closeInvoice} aria-label="Close invoice">
        <label>Closure action<select name="status">
          {canCancel && <option value="cancelled">Cancel invoice</option>}
          {open && <option value="written_off">Write off outstanding balance</option>}
        </select></label>
        <label>Closure reason<textarea name="reason" required maxLength={500} /></label>
        <label className="flex items-start gap-2"><input type="checkbox" required className="m-0 w-auto" />Confirm this invoice will be closed</label>
        <button className="secondary w-fit" disabled={close.pending}>Confirm closure</button><Feedback error={close.error} notice={close.notice} />
      </form>
    </details>}
  </section>;
}

export function InvoiceSchedule({ route, schedule, editable, invoice }: {
  route: string; schedule: Recurrence | null; editable: boolean; invoice: Invoice;
}) {
  const router = useRouter();
  const state = useCustomerMutation();
  async function configure(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const result = await state.submit(`${route}/recurrence`, "PUT", {
      frequencyMonths: Number(fields.get("frequency")), nextRunOn: fields.get("nextRunOn"), active: fields.has("active"),
    }, "Recurring invoice preferences saved.");
    if (result.ok) router.refresh();
  }
  if (invoice.status !== "issued" && !schedule) return null;
  return <section className={panel} aria-labelledby="invoice-recurrence-title">
    <h2 id="invoice-recurrence-title" className="font-semibold">Recurring invoice</h2>
    <p className="text-sm text-muted">Recurrence creates drafts for review. No invoice is issued or sent automatically.</p>
    {schedule?.lastDraftId && <Link className="w-fit text-sm font-semibold text-brand-hover underline"
      href={`/workspace/invoices?invoice=${schedule.lastDraftId}`}>Open most recent recurring draft</Link>}
    {editable && invoice.status === "issued" ? <form className="grid gap-3 text-sm" onSubmit={configure} aria-label="Recurring invoice">
      <div className="grid gap-3 sm:grid-cols-2">
        <label>Frequency<select name="frequency" defaultValue={schedule?.frequencyMonths ?? 1}>
          <option value="1">Monthly</option><option value="3">Quarterly</option><option value="12">Annually</option>
        </select></label>
        <label>Next run<input type="date" name="nextRunOn" defaultValue={schedule?.nextRunOn ?? ""} required /></label>
      </div>
      <label className="flex items-center gap-2"><input name="active" type="checkbox" className="m-0 w-auto"
        defaultChecked={schedule?.active ?? true} />Enable recurring drafts</label>
      <button className="primary w-fit" disabled={state.pending}>Save recurrence</button><Feedback error={state.error} notice={state.notice} />
    </form> : <p className="text-sm">{schedule?.active && invoice.status === "issued" ? `Next scheduled for ${displayDate(schedule.nextRunOn)}` : "No active recurrence."}</p>}
  </section>;
}

export function InvoiceTimeline({ events, next }: { events: Page<InvoiceEvent>; next?: string }) {
  return <section className={panel} aria-labelledby="invoice-activity-title">
    <h2 id="invoice-activity-title" className="font-semibold">Activity timeline</h2>
    {events.items.length ? <ol className="grid gap-2 text-sm">{events.items.map((event) => <li key={event.id} className="border-b border-line pb-2">
      <p className="font-semibold">{event.action.split(".").map((part) => part.replaceAll("_", " ")).join(" · ")}</p>
      <p className="text-muted">{event.actor ?? "Former user"} · {displayDate(event.createdAt.slice(0, 10))}</p>
    </li>)}</ol> : <p className="text-sm text-muted">No more activity on this page.</p>}
    {next && <Link href={next} className="secondary w-fit">More activity</Link>}
  </section>;
}
