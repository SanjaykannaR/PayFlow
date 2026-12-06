export default function Loading() {
  return <section aria-busy="true" className="grid gap-4"><h1 className="workspace-title">AI Collection</h1>
    <p role="status">Loading collection activity…</p><div className="surface h-44 motion-safe:animate-pulse" aria-hidden="true" /></section>;
}
