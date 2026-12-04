"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Feedback, useCustomerMutation } from "../customers/customer-manager";
import type { Invoice, InvoiceLine } from "./receivables";

const invoiceTemplate = [
  "invoiceKey,customerId,number,dueDate,paymentTermsDays,gstMode,notes,description,quantity,unitPricePaise,discountPaise,gstRateBps,kind,taxCode",
  "example-1,REPLACE_WITH_CUSTOMER_ID,,,30,inter,,Synthetic consulting service,1,100000,0,1800,service,9983",
].join("\r\n");

export function BulkInvoiceImport({ prefix }: { prefix: string }) {
  const router = useRouter();
  const state = useCustomerMutation();
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const file = new FormData(form).get("csv");
    if (!(file instanceof File) || !file.size || file.size > 60_000) {
      state.setError("Choose a nonempty CSV file up to 60 KB.");
      return;
    }
    try {
      const result = await state.submit(`${prefix}/invoices/import`, "POST", { csv: await file.text() }, "");
      if (result.ok) {
        state.setNotice(`Imported ${result.data.imported} invoice ${result.data.imported === 1 ? "draft" : "drafts"}.`);
        form.reset();
        router.refresh();
      }
    } catch { state.setError("The CSV could not be read."); }
  }
  return <details className="surface p-4">
    <summary className="font-semibold text-brand-hover">Import invoice CSV</summary>
    <form className="mt-4 grid max-w-xl gap-3" onSubmit={save} aria-label="Import invoice CSV">
      <p className="text-sm text-muted">Use one row per line item and the same invoice key for lines on the same draft. Copy each customer ID from their profile URL.</p>
      <a className="w-fit text-sm font-semibold text-brand-hover underline"
        href={`data:text/csv;charset=utf-8,${encodeURIComponent(invoiceTemplate)}`} download="payflow-invoice-template.csv">Download invoice template</a>
      <label>Invoice CSV<input type="file" name="csv" accept=".csv,text/csv" required /></label>
      <button className="primary w-fit" disabled={state.pending}>Import drafts</button>
      <Feedback error={state.error} notice={state.notice} />
    </form>
  </details>;
}

export type ExtractionReview = {
  file: File; proof: string;
  suggestions: { number?: string; customerName?: string; dueDate?: string; gstMode?: Invoice["gstMode"]; items?: Partial<InvoiceLine>[] };
};

export async function multipartInvoice(url: string, form: FormData) {
  const response = await fetch(url, { method: "POST", body: form });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(typeof result?.message === "string" ? result.message : "The request could not be completed.");
  return result;
}

export function ExtractionBox({ prefix, onReview, onReset, reviewing }: {
  prefix: string; onReview: (value: ExtractionReview) => void; onReset: () => void; reviewing: boolean;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function extract(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const file = form.get("file");
    if (!(file instanceof File) || !file.size || file.size > 2 * 1024 * 1024) {
      setError("Choose a PDF, PNG, or JPEG up to 2 MB.");
      return;
    }
    setPending(true);
    setError("");
    try { onReview({ file, ...await multipartInvoice(`${prefix}/invoices/extract`, form) }); }
    catch (cause) { setError((cause as Error).message); }
    finally { setPending(false); }
  }
  if (reviewing) return <div className="rounded-xl border border-line bg-brand-soft p-4">
    <p className="font-semibold">Review the extracted invoice</p>
    <p className="mt-1 text-sm text-muted">Check each field against the source. Review and confirmation are required to save this draft.</p>
    <button className="mt-2 text-sm font-semibold text-brand-hover underline" type="button" onClick={onReset}>Discard extraction</button>
  </div>;
  return <details className="rounded-xl border border-line p-4">
    <summary className="font-semibold text-brand-hover">Extract from a PDF or image</summary>
    <form className="mt-3 grid gap-3" onSubmit={extract} aria-label="Extract invoice data">
      <label>Source invoice<input type="file" name="file" accept=".pdf,.png,.jpg,.jpeg" required /></label>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="consent" value="true" required className="m-0 w-auto" />
        Send this document to the configured AI provider to suggest invoice fields.
      </label>
      <button className="secondary w-fit" disabled={pending}>{pending ? "Extracting…" : "Extract for review"}</button>
      <Feedback error={error} notice="" />
    </form>
  </details>;
}
