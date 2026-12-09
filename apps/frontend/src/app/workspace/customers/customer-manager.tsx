"use client";

import { Download, Pencil, Plus, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { parseRupees, rupeeInput } from "../invoices/receivables";
import { customerPath, profileHref, type Customer } from "./customer-data";
import styles from "./customers.module.css";

export type { Customer } from "./customer-data";

const template = [
  "name,companyName,contactPerson,email,phone,gstin,billingAddress,paymentTermsDays,creditLimitPaise,collectionPreference",
  "Demo Precision Works,Demo Precision Works Pvt Ltd,Accounts Team,accounts@example.test,,,,30,5000000,email",
].join("\r\n");

export function useCustomerMutation() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  async function submit(path: string, method: string, body: object | null, message: string, headers?: Record<string, string>) {
    setPending(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(path, { method,
        headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(typeof data?.message === "string" ? data.message : "The request failed. Try again.");
      setNotice(message);
      return { ok: true as const, data };
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The request failed. Try again.");
      return { ok: false as const, data: null };
    } finally {
      setPending(false);
    }
  }
  return { pending, error, notice, setError, setNotice, submit };
}

export function Feedback({ error, notice }: { error: string; notice: string }) {
  return <>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {notice && <p role="status" className="text-sm text-brand-hover">{notice}</p>}
  </>;
}

function CustomerEditor({ organization, customer, onClose }: { organization: string; customer?: Customer; onClose: () => void }) {
  const router = useRouter();
  const state = useCustomerMutation();
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const credit = form.get("creditLimit");
    let creditLimitPaise = null;
    try { if (credit) creditLimitPaise = parseRupees(credit); }
    catch (error) { state.setError((error as Error).message); return; }
    const input = Object.fromEntries(["name", "companyName", "contactPerson", "email", "phone", "gstin", "billingAddress",
      "collectionPreference", "category"].map((key) => [key, String(form.get(key) ?? "").trim() || null]));
    const days = form.get("paymentTermsDays");
    const result = await state.submit(`/api/v1/orgs/${organization}/customers${customer ? `/${customer.id}` : ""}`,
      customer ? "PATCH" : "POST", { ...input, paymentTermsDays: days === "" ? null : Number(days), creditLimitPaise },
      customer ? "Customer updated." : "Customer added.");
    if (result.ok) {
      if (customer) router.refresh();
      else router.push(profileHref(result.data.id));
    }
  }
  const fields = [
    ["name", "Customer name", 160, "text"], ["companyName", "Company name", 160, "text"],
    ["contactPerson", "Contact person", 160, "text"], ["email", "Billing email", 254, "email"],
    ["phone", "Phone", 32, "tel"], ["gstin", "GSTIN", 15, "text"],
  ] as const;

  return <form className={`surface ${styles.editor}`} onSubmit={save} aria-label={customer ? "Edit customer" : "New customer"}>
    <h2>{customer ? "Edit customer" : "New customer"}</h2>
    <div className={styles.fieldGrid}>
      {fields.map(([key, label, max, type]) => <label key={key}>{label}
        <input name={key} type={type} maxLength={max} required={key === "name"} defaultValue={customer?.[key] ?? ""} />
      </label>)}
      <label>Payment terms (days)<input name="paymentTermsDays" type="number" min={0} max={365} defaultValue={customer?.paymentTermsDays ?? ""} /></label>
      <label>Credit limit (₹)<input name="creditLimit" inputMode="decimal" defaultValue={rupeeInput(customer?.creditLimitPaise ?? undefined)} /></label>
      <label>Collection preference<select name="collectionPreference" defaultValue={customer?.collectionPreference ?? "email"}>
        <option value="email">Email reminders eligible</option><option value="paused">Pause reminders</option>
      </select></label>
      <label>Customer category<select name="category" defaultValue={customer?.category ?? "standard"}>
        <option value="standard">Standard</option><option value="priority">Priority</option><option value="strategic">Strategic</option>
      </select></label>
      <label className={styles.wide}>Billing address<textarea name="billingAddress" rows={2} maxLength={650}
        defaultValue={customer?.billingAddress ?? ""} /></label>
    </div>
    <Feedback error={state.error} notice={state.notice} />
    <div className={styles.actions}><button className="primary" disabled={state.pending}>{state.pending ? "Saving…" : "Save customer"}</button>
      <button className="secondary" type="button" onClick={onClose} disabled={state.pending}>Close form</button></div>
  </form>;
}

export function DirectoryActions({ organization, exportQuery, manager }: { organization: string; exportQuery: string; manager: boolean }) {
  const router = useRouter();
  const [panel, setPanel] = useState<"create" | "import" | null>(null);
  const state = useCustomerMutation();
  async function importFile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const file = new FormData(event.currentTarget).get("csv");
    if (!(file instanceof File) || !file.size || file.size > 60_000) {
      state.setError("Choose a nonempty CSV file up to 60 KB.");
      return;
    }
    const result = await state.submit(`/api/v1/orgs/${organization}/customers/import`, "POST", { csv: await file.text() }, "");
    if (result.ok) {
      state.setNotice(`Imported ${result.data.imported} ${result.data.imported === 1 ? "customer" : "customers"}.`);
      router.refresh();
    }
  }
  return <>
    <div className={styles.heading}>
      <div><h1 className="workspace-title">Customers</h1><p className="workspace-subtitle">Manage billing relationships and see each customer’s receivables.</p></div>
      <div className={styles.actions}>
        <a className="secondary" href={`${customerPath}/export?${exportQuery}`}><Download size={16} aria-hidden="true" />Export CSV</a>
        {manager && <>
          <button className="secondary" type="button" aria-expanded={panel === "import"} onClick={() => setPanel(panel === "import" ? null : "import")}>
            <Upload size={16} aria-hidden="true" />Import CSV</button>
          <button className="primary" type="button" aria-expanded={panel === "create"} onClick={() => setPanel(panel === "create" ? null : "create")}>
            <Plus size={16} aria-hidden="true" />Add customer</button>
        </>}
      </div>
    </div>
    {panel === "create" && <CustomerEditor organization={organization} onClose={() => setPanel(null)} />}
    {panel === "import" && <form className={`surface ${styles.editor}`} aria-label="Import customers" onSubmit={importFile}>
      <h2>Import customers</h2>
      <p className={styles.muted}>Upload up to 200 rows. If any row fails validation, the batch is rolled back.</p>
      <a className={styles.textLink} href={`data:text/csv;charset=utf-8,${encodeURIComponent(template)}`} download="payflow-customer-template.csv">Download sample CSV</a>
      <label>Customer CSV<input type="file" name="csv" accept=".csv,text/csv" required /></label>
      <div className={styles.actions}><button className="primary" disabled={state.pending}>{state.pending ? "Importing…" : "Import customers"}</button></div>
      <Feedback error={state.error} notice={state.notice} />
    </form>}
  </>;
}

export function ProfileActions({ organization, customer }: { organization: string; customer: Customer }) {
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const router = useRouter();
  const state = useCustomerMutation();
  const status = customer.status === "active" ? "archived" : "active";
  async function changeStatus() {
    const result = await state.submit(`/api/v1/orgs/${organization}/customers/${customer.id}/lifecycle`, "POST", { status },
      status === "archived" ? "Customer archived. Financial history is still available." : "Customer restored.");
    if (result.ok) { setConfirming(false); router.refresh(); }
  }
  return <>
    <div className={styles.actions}>
      <button className="secondary" type="button" aria-expanded={editing} onClick={() => setEditing(!editing)}>
        <Pencil size={16} aria-hidden="true" />Edit customer</button>
      <button className="secondary" type="button" aria-expanded={confirming} onClick={() => setConfirming(!confirming)}>
        {status === "archived" ? "Archive customer" : "Restore customer"}</button>
    </div>
    {confirming && <div className={`surface ${styles.editor}`}>
      <p>{status === "archived" ? "Archive this customer to prevent new invoices and reminders. Existing balances and records stay available."
        : "Restore this customer to allow new invoices. Collection preferences still apply."}</p>
      <div className={styles.actions}><button type="button" className="primary" disabled={state.pending}
        onClick={() => void changeStatus()}>Confirm {status === "archived" ? "archive" : "restore"}</button>
      <button type="button" className="secondary" disabled={state.pending} onClick={() => setConfirming(false)}>Cancel</button></div>
    </div>}
    <Feedback error={state.error} notice={state.notice} />
    {editing && <CustomerEditor organization={organization} customer={customer} onClose={() => setEditing(false)} />}
  </>;
}
