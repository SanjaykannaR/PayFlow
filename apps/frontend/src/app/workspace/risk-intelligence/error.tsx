"use client";

export default function RiskError({ reset }: { reset: () => void }) {
  return <section className="grid gap-4"><h1 className="workspace-title">Risk Intelligence</h1>
    <p role="alert">Risk data could not be loaded.</p><button className="secondary w-fit" onClick={reset}>Retry</button></section>;
}
