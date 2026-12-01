"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";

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
    {editable && <button type="button" className="primary justify-self-start" disabled={pending}
      onClick={() => { setEditing(null); setCreating(true); setError(""); }}>Add customer</button>}
    {editable && (creating || editing) && <form key={editing?.id ?? "new"} className="grid max-w-md gap-3" onSubmit={save}>
      <h2 className="text-xl font-semibold">{editing ? "Edit customer" : "New customer"}</h2>
      <label>Name<input name="name" defaultValue={editing?.name} maxLength={160} required /></label>
      <label>Billing email<input name="email" type="email" defaultValue={editing?.email ?? ""} maxLength={254} /></label>
      <div className="flex gap-3">
        <button className="primary" disabled={pending}>Save customer</button>
        <button type="button" className="text-blue-800" disabled={pending}
          onClick={() => { setCreating(false); setEditing(null); setError(""); }}>Cancel</button>
      </div>
    </form>}
    {error && <p role="alert" className="text-red-700">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {items.length ? <ul className="divide-y divide-slate-200 rounded-md border border-slate-200">
      {items.map((customer) => <li className="flex flex-wrap justify-between gap-3 p-4" key={customer.id}>
        <div className="min-w-0 break-words">
          <p className="font-medium">{customer.name}</p>
          {customer.email && <p className="text-sm text-slate-600">{customer.email}</p>}
        </div>
        {editable && <button type="button" className="text-blue-800 underline" disabled={pending}
          aria-label={`Edit ${customer.name}`}
          onClick={() => { setCreating(false); setEditing(customer); setError(""); }}>Edit</button>}
      </li>)}
    </ul> : <p>No customers on this page.</p>}
  </>;
}
