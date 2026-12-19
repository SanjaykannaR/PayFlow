"use client";

import { useState, type FormEvent } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { parseRupees } from "../invoices/receivables";
import { Feedback, useCustomerMutation } from "./customer-manager";
import type { Contact } from "./customer-data";
import styles from "./customers.module.css";

export const CustomerApprovalRequest = dynamic(
  () => import("../approvals/approval-controls").then((module) => module.NewRequest),
  { ssr: false },
);

export function CustomerContacts({ prefix, contacts, manager }: { prefix: string; contacts: Contact[]; manager: boolean }) {
  const router = useRouter();
  const [editing, setEditing] = useState<Contact | "new" | null>(null);
  const state = useCustomerMutation();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const id = editing && editing !== "new" ? editing.id : null;
    const data = Object.fromEntries(["name", "email", "phone", "role"].map((field) => [field, form.get(field)?.toString().trim() || null]));
    const result = await state.submit(`${prefix}/contacts${id ? `/${id}` : ""}`, id ? "PATCH" : "POST", data, "Contact saved.");
    if (result.ok) { setEditing(null); router.refresh(); }
  }
  async function remove() {
    if (!editing || editing === "new") return;
    const result = await state.submit(`${prefix}/contacts/${editing.id}`, "DELETE", null, "Contact removed.");
    if (result.ok) { setEditing(null); router.refresh(); }
  }
  const selected = editing === "new" ? null : editing;
  return <>
    {contacts.length ? <ul className={styles.records}>{contacts.map((contact) => <li key={contact.id}>
      <div><strong>{contact.name}</strong>
        <p className={styles.muted}>{[contact.role, contact.email, contact.phone].filter(Boolean).join(" · ") || "No contact details recorded"}</p></div>
      {manager && <button aria-label={`Edit contact ${contact.name}`} type="button" className="secondary" onClick={() => setEditing(contact)}>Edit</button>}
    </li>)}</ul> : <p className={styles.muted}>No additional contacts.</p>}
    {manager && !editing && <button type="button" className="secondary" onClick={() => setEditing("new")}>Add contact</button>}
    {editing && <form key={selected?.id ?? "new"} className={styles.formStack} onSubmit={save} aria-label="Customer contact">
      <div className={styles.fieldGrid}>
        <label>Name<input name="name" defaultValue={selected?.name} maxLength={160} required /></label>
        <label>Role<input name="role" defaultValue={selected?.role ?? ""} maxLength={80} /></label>
        <label>Email<input type="email" name="email" defaultValue={selected?.email ?? ""} maxLength={254} /></label>
        <label>Phone<input type="tel" name="phone" defaultValue={selected?.phone ?? ""} maxLength={32} /></label>
      </div>
      <div className={styles.actions}>
        <button className="primary" disabled={state.pending}>Save contact</button>
        <button className="secondary" type="button" disabled={state.pending} onClick={() => setEditing(null)}>Cancel</button>
        {selected && <button className="secondary" type="button" disabled={state.pending} onClick={() => void remove()}>Remove contact</button>}
      </div>
    </form>}
    <Feedback error={state.error} notice={state.notice} />
  </>;
}

export function CustomerNoteForm({ prefix }: { prefix: string }) {
  const router = useRouter();
  const state = useCustomerMutation();
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const result = await state.submit(`${prefix}/notes`, "POST", { body: new FormData(form).get("body") }, "Internal note added.");
    if (result.ok) { form.reset(); router.refresh(); }
  }
  return <form onSubmit={save} className={styles.formStack}>
    <label>Internal note<textarea name="body" maxLength={2000} rows={3} required /></label>
    <button className="primary w-fit" disabled={state.pending}>Add note</button>
    <Feedback error={state.error} notice={state.notice} />
  </form>;
}

export function PromiseForm({ prefix }: { prefix: string }) {
  const router = useRouter();
  const state = useCustomerMutation();
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    let amountPaise;
    try { amountPaise = parseRupees(fields.get("amount")); }
    catch (error) { state.setError((error as Error).message); return; }
    const result = await state.submit(`${prefix}/promises`, "POST", {
      dueDate: fields.get("dueDate"), amountPaise, note: fields.get("note")?.toString().trim() || null,
    }, "Payment promise recorded.");
    if (result.ok) { form.reset(); router.refresh(); }
  }
  return <form className={styles.formStack} onSubmit={save} aria-label="Record payment promise">
    <div className={styles.fieldGrid}>
      <label>Promised date<input type="date" name="dueDate" required /></label>
      <label>Promised amount (₹)<input name="amount" inputMode="decimal" required /></label>
      <label className={styles.wide}>Note<textarea name="note" rows={2} maxLength={500} /></label>
    </div>
    <button className="primary w-fit" disabled={state.pending}>Record promise</button>
    <Feedback error={state.error} notice={state.notice} />
  </form>;
}

export function PromiseOutcome({ prefix, id }: { prefix: string; id: string }) {
  const router = useRouter();
  const state = useCustomerMutation();
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const status = new FormData(event.currentTarget).get("status");
    const result = await state.submit(`${prefix}/promises/${id}`, "PATCH", { status }, "Outcome recorded.");
    if (result.ok) router.refresh();
  }
  return <form onSubmit={save} className={styles.outcome}>
    <label>Outcome<select name="status" defaultValue="kept"><option value="kept">Kept</option><option value="cancelled">Cancelled</option></select></label>
    <button className="secondary" disabled={state.pending}>Save outcome</button>
    <Feedback error={state.error} notice={state.notice} />
  </form>;
}
