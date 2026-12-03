import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { Brand } from "./brand";

export default function Home() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-3xl items-center px-5 py-12">
      <section className="surface w-full bg-gradient-to-br from-white to-brand-soft p-7 sm:p-12" aria-label="PayFlow AI">
        <Brand />
        <h1 className="mt-8 max-w-[18ch] text-4xl font-semibold tracking-tight sm:text-5xl">Receivables and financial intelligence for Indian MSMEs</h1>
        <Link className="primary mt-7" href="/workspace">Open workspace <ArrowUpRight size={17} aria-hidden="true" /></Link>
      </section>
    </main>
  );
}
