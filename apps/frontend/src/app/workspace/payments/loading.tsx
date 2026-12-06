export default function LoadingPayments() {
  return <section aria-busy="true" className="grid gap-4">
    <h1 className="workspace-title">Payments</h1>
    <p role="status">Loading payment data…</p>
    <div aria-hidden="true" className="surface h-32 motion-safe:animate-pulse" />
    <div aria-hidden="true" className="surface h-52 motion-safe:animate-pulse" />
  </section>;
}
