export default function RiskLoading() {
  return <section className="grid gap-4" aria-busy="true"><h1 className="workspace-title">Risk Intelligence</h1>
    <p role="status">Loading risk assessments…</p><div className="surface h-40 motion-safe:animate-pulse" aria-hidden="true" /></section>;
}
