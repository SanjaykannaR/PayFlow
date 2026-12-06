"use client";

export default function PaymentError({ reset }: { reset: () => void }) {
  return <section className="grid gap-4">
    <h1 className="workspace-title">Payments</h1>
    <p role="alert">Payment data could not be loaded.</p>
    <button type="button" className="secondary w-fit" onClick={reset}>Retry</button>
  </section>;
}
