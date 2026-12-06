"use client";

export default function ApprovalError({ reset }: { reset: () => void }) {
  return <section>
    <h1 className="workspace-title">Approval Center</h1>
    <p role="alert">The Approval Center could not be loaded.</p>
    <button className="secondary mt-3" onClick={reset}>Try again</button>
  </section>;
}
