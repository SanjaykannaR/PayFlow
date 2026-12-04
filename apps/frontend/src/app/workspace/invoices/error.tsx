"use client";

export default function InvoiceError({ reset }: { reset: () => void }) {
  return <section className="surface grid gap-3 p-5" role="alert">
    <h1 className="workspace-title">Invoices are unavailable</h1>
    <p className="text-muted">Try loading the invoice workspace again.</p>
    <button type="button" className="secondary w-fit" onClick={reset}>Try again</button>
  </section>;
}
