import Link from "next/link";

export default function Home() {
  return (
    <main className="mx-auto max-w-3xl px-6 py-16 text-slate-900">
      <h1 className="text-4xl font-semibold">PayFlow AI</h1>
      <p className="mt-4 text-lg text-slate-700">
        Receivables and financial intelligence for Indian MSMEs.
      </p>
      <Link className="primary mt-6 inline-block" href="/workspace">Open workspace</Link>
    </main>
  );
}
