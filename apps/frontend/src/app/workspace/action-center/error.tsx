"use client";

export default function ActionCenterError({ reset }: { reset: () => void }) {
  return <section>
    <h1 className="workspace-title">Action Center</h1>
    <p role="alert">Action Center could not be loaded.</p>
    <button className="secondary mt-3" onClick={reset}>Try again</button>
  </section>;
}
