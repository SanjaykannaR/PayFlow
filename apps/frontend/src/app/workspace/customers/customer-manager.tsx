"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Building2, Pencil, Plus } from "lucide-react";

export type Customer = { id: string; name: string; email: string | null };

export function CustomerManager({ orgId, items, editable }: {
  orgId: string;
  items: Customer[];
  editable: boolean;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<Customer | null>(null);
  const [creating, setCreating] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setPending(true);
    setError("");
    setNotice("");
    try {
      const path = `/api/v1/orgs/${orgId}/customers${editing ? `/${editing.id}` : ""}`;
      const response = await fetch(path, {
        method: editing ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: fields.get("name"), email: fields.get("email") || null }),
      });
      if (!response.ok) {
        const failure = await response.json().catch(() => null);
        throw new Error(failure?.message ?? "Unable to save customer");
      }
      setNotice(editing ? "Customer updated." : "Customer added.");
      setEditing(null);
      setCreating(false);
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save customer");
    } finally {
      setPending(false);
    }
  }

  return <>
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div><h1 className="workspace-title">Customers</h1><p className="workspace-subtitle">Manage customer records and billing contacts.</p></div>
      {editable && <button type="button" className="primary" disabled={pending}
        onClick={() => { setEditing(null); setCreating(true); setError(""); }}><Plus size={17} aria-hidden="true" />Add customer</button>}
    </div>
    {editable && (creating || editing) && <form key={editing?.id ?? "new"} className="surface grid max-w-lg gap-4 p-5" onSubmit={save}>
      <h2 className="text-lg font-semibold tracking-tight">{editing ? "Edit customer" : "New customer"}</h2>
      <label>Name<input name="name" defaultValue={editing?.name} maxLength={160} required /></label>
      <label>Billing email<input name="email" type="email" defaultValue={editing?.email ?? ""} maxLength={254} /></label>
      <div className="flex gap-3">
        <button className="primary" disabled={pending}>Save customer</button>
        <button type="button" className="secondary" disabled={pending}
          onClick={() => { setCreating(false); setEditing(null); setError(""); }}>Cancel</button>
      </div>
    </form>}
    {error && <p role="alert" className="text-red-700">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {items.length ? <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {items.map((customer) => <li className="surface flex min-w-0 items-start gap-3 p-4 sm:p-5" key={customer.id}>
        <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-brand-soft text-brand-hover">
          <Building2 size={18} aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <p className="text-sm font-semibold">{customer.name}</p>
          <p className="mt-1 text-xs text-muted">{customer.email ?? "No billing email"}</p>
        </div>
        {editable && <button type="button" className="secondary min-h-8 shrink-0 px-2 py-1 text-xs" disabled={pending}
          aria-label={`Edit ${customer.name}`}
          onClick={() => { setCreating(false); setEditing(customer); setError(""); }}><Pencil size={13} aria-hidden="true" />Edit</button>}
      </li>)}
    </ul> : <p className="surface p-5 text-sm text-muted">No customers on this page.</p>}
  </>;
}
