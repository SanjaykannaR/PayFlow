"use client";
import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { Saved } from "./report-data";

export function PrintReport() { return <button className="secondary" onClick={() => window.print()}>Print this page</button>; }
export function ConfigurationControls({ endpoint, kind, filters, saved }: {
  endpoint: string; kind: string; filters: Record<string,string>; saved: Saved[];
}) {
  const router = useRouter();
  const [error,setError] = useState("");
  const [pending,setPending] = useState(false);
  async function send(path: string, method: string, body?: object) {
    setPending(true); setError("");
    try {
      const response = await fetch(path, {method,headers:{"Content-Type":"application/json"},body:body ? JSON.stringify(body) : undefined});
      if (!response.ok) { const value = await response.json(); throw new Error(value.message ?? "Could not save report"); }
      router.refresh();
    } catch(e) { setError(e instanceof Error ? e.message : "Request failed"); }
    finally { setPending(false); }
  }
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    void send(endpoint,"POST",{name:data.get("name"),kind,filters,daily:data.get("daily")==="on"});
  }
  return <details><summary>Saved reports and daily generation</summary>
    <form onSubmit={save} className="flex flex-wrap items-end gap-3 py-4">
      <label className="w-full sm:w-56">Configuration name<input name="name" required maxLength={80} /></label>
      <label className="inline-flex min-h-10 min-w-0 items-center gap-2">
        <input className="m-0 size-4 shrink-0 p-0 accent-brand" type="checkbox" name="daily" />
        <span>Generate daily internally</span>
      </label>
      <button className="secondary" disabled={pending}>Save configuration</button>
    </form>
    <p className="text-muted">Daily reports use a rolling range of the saved duration. The latest generated report appears here.</p>
    {error && <p role="alert">{error}</p>}
    <ul>{saved.map(item => <li className="my-3" key={item.id}>
      <a className="font-semibold underline" href={"/workspace/reports?"+new URLSearchParams({...item.filters,kind:item.kind})}>{item.name}</a>
      <span> · {item.nextAt ? "Daily" : "On demand"}</span>
      {item.generatedAt && <span> · Generated {new Date(item.generatedAt).toLocaleString()}</span>}
      {item.summary && <details><summary>Latest generated result</summary>
        {"metrics" in item.summary ? <a href={"/workspace/reports?saved="+item.id}>Open generated report</a> : <p role="alert">{item.summary.error}</p>}
      </details>}
      <button className="secondary ml-3" disabled={pending} onClick={() => void send(endpoint+"/"+item.id,"DELETE")}>Delete</button>
    </li>)}</ul>
  </details>;
}

