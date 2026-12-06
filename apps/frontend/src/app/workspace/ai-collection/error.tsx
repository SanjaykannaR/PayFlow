"use client";

export default function CollectionError({ reset }: { reset: () => void }) {
  return <section className="grid gap-4"><h1 className="workspace-title">AI Collection</h1>
    <p role="alert">Collection activity could not be loaded.</p><button className="secondary w-fit" onClick={reset}>Try again</button></section>;
}
