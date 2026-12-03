"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { History, Mail, Send, Sparkles } from "lucide-react";
import styles from "./reminder-review.module.css";

export type ReminderDraft = {
  id: string;
  revision: number;
  recipient: string;
  subject: string;
  body: string;
  status: "draft" | "approved" | "needs_revision";
  approvalId: string | null;
  deliveryId: string | null;
  deliveryStatus: "queued" | "sending" | "sent" | "failed" | "blocked" | "uncertain" | null;
};

export type CollectionRun = { id: string; createdAt: string; status: "running" | "drafted" | "failed" };
type RunEvent = { id: string; createdAt: string; action: string; actorId: string; metadata: Record<string, string> };
const dateTime = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });

export function CollectionHistory({ prefix, run }: { prefix: string; run: CollectionRun }) {
  const [events, setEvents] = useState<RunEvent[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function load(after?: string) {
    setPending(true);
    setError("");
    try {
      const response = await fetch(`${prefix}/collection-runs/${run.id}/history${after ? `?after=${after}` : ""}`);
      if (!response.ok) throw new Error("Unable to load run history.");
      const { items, nextCursor } = await response.json();
      setEvents((prior) => after ? [...(prior ?? []), ...items] : items);
      setCursor(nextCursor);
    } catch { setError("Unable to load run history."); }
    finally { setPending(false); }
  }

  return <details className={styles.history} onToggle={(event) => {
    if (event.currentTarget.open && events === null && !pending) void load();
  }}>
    <summary><History size={15} aria-hidden="true" /><time dateTime={run.createdAt}>{dateTime.format(new Date(run.createdAt))}</time>
      <span className="status-tag" data-tone={run.status === "drafted" ? "green" : run.status === "failed" ? "rose" : "indigo"}>{run.status}</span>
    </summary>
    {pending && <p role="status">Loading history…</p>}
    {error && <p role="alert">{error} <button type="button" onClick={() => void load()}>Try again</button></p>}
    {events && <ul className={styles.timeline}>
      {[...events].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((event) => <li key={event.id}>
        <strong>{event.action.replace(/^collections\./, "").replaceAll("_", " ")}</strong>
        <time dateTime={event.createdAt}>{dateTime.format(new Date(event.createdAt))}</time>
        {event.metadata.reason && <span>{event.metadata.reason.replaceAll("_", " ")}</span>}
      </li>)}
    </ul>}
    {cursor && <button type="button" className="primary mt-2" disabled={pending} onClick={() => void load(cursor)}>More events</button>}
  </details>;
}

async function mutate<T>(endpoint: string, method: "POST" | "PATCH", body: object, key?: string): Promise<T> {
  const response = await fetch(endpoint, { method, body: JSON.stringify(body), headers: {
    "Content-Type": "application/json", ...(key ? { "Idempotency-Key": key } : {}),
  } });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(typeof result?.message === "string" ? result.message : "The request failed.");
  return result;
}

export function GenerateReminder({ prefix, invoiceId }: { prefix: string; invoiceId: string }) {
  const router = useRouter();
  const key = useRef<string | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");

  async function generate() {
    key.current ??= crypto.randomUUID();
    setPending(true);
    setMessage("");
    try {
      const { runId } = await mutate<{ runId: string }>(`${prefix}/collection-runs`, "POST", { invoiceId }, key.current);
      const response = await fetch(`${prefix}/collection-runs/${runId}`, { cache: "no-store" });
      if (!response.ok) throw new Error("Unable to check the drafting run. Try again.");
      const { status } = await response.json();
      if (status === "running") { setMessage("Drafting is still in progress. Check again shortly."); return; }
      key.current = null;
      setMessage(status === "drafted" ? "Reminder draft created." : "Drafting failed. Check the invoice and billing email, then try again.");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to create a reminder draft.");
    } finally {
      setPending(false);
    }
  }

  return <div className="grid justify-items-start gap-2">
    <button type="button" className="primary" disabled={pending} onClick={generate}>
      <Sparkles size={16} aria-hidden="true" />{pending ? "Drafting…" : "Draft reminder"}
    </button>
    {message && <p role="status">{message}</p>}
  </div>;
}

export function ReminderReview({ prefix, draft }: { prefix: string; draft: ReminderDraft }) {
  const router = useRouter();
  const [subject, setSubject] = useState(draft.subject);
  const [body, setBody] = useState(draft.body);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const sendKey = useRef<string | null>(null);
  const dirty = subject !== draft.subject || body !== draft.body;
  const endpoint = `${prefix}/reminder-drafts/${draft.id}`;
  const locked = draft.deliveryStatus !== null && ["queued", "sending", "sent", "uncertain"].includes(draft.deliveryStatus);

  async function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const action = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value");
    if (pending || locked || (action === "approve" && (dirty || draft.status !== "draft")) ||
      (action === "send" && (dirty || !draft.approvalId || draft.deliveryId))) return;
    setPending(true);
    setError("");
    try {
      if (action === "send") {
        sendKey.current ??= crypto.randomUUID();
        await mutate(`${endpoint}/send`, "POST", { approvalId: draft.approvalId }, sendKey.current);
      } else if (action === "approve") await mutate(`${endpoint}/approve`, "POST", { revision: draft.revision });
      else await mutate(endpoint, "PATCH", { revision: draft.revision, subject, body });
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to update the reminder.");
    } finally {
      setPending(false);
    }
  }

  return <div className={styles.review}><form onSubmit={review} className={styles.form} aria-label="Review reminder draft">
    <div className={styles.topline}>
      <span className={styles.emailTitle}><Mail size={16} aria-hidden="true" /> Reminder email</span>
      <span className="status-tag" data-tone={draft.status === "approved" ? "green" : draft.status === "needs_revision" ? "amber" : "indigo"}>
        {draft.status === "approved" ? "Approved" : draft.status === "needs_revision" ? "Needs revision" : "Awaiting approval"}
      </span>
    </div>
    <div className={styles.recipient}><strong>To</strong><span>{draft.recipient}</span><small>Rev. {draft.revision}</small></div>
    {draft.status === "needs_revision" && <p className={styles.note}>Save a revision to use the customer’s current billing email.</p>}
    <label className={styles.field}>Subject
      <input value={subject} onChange={(event) => setSubject(event.target.value)} required maxLength={200} disabled={pending || locked} />
    </label>
    <label className={styles.field}>Message
      <textarea
        value={body} onChange={(event) => setBody(event.target.value)} required maxLength={4000} rows={6} disabled={pending || locked} />
    </label>
    <div className={styles.actions}>
      <button className="secondary" type="submit" value="save" disabled={pending || locked || (!dirty && draft.status !== "needs_revision")}>
        Save revision
      </button>
      <button className="primary" type="submit" value="approve" disabled={pending || locked || dirty || draft.status !== "draft"}>
        Approve revision
      </button>
      {draft.approvalId && !draft.deliveryId && <button className="primary" type="submit" value="send" disabled={pending || dirty}>
        <Send size={14} aria-hidden="true" />Queue approved email
      </button>}
      {draft.deliveryStatus && <p role="status" className="status-tag" data-tone={draft.deliveryStatus === "sent" ? "green" :
        draft.deliveryStatus === "blocked" || draft.deliveryStatus === "failed" ? "rose" : "amber"}>Delivery {draft.deliveryStatus}</p>}
      {(draft.deliveryStatus === "queued" || draft.deliveryStatus === "sending" || draft.deliveryStatus === "uncertain") &&
        <button className={styles.refresh} type="button" onClick={() => router.refresh()}>Refresh delivery status</button>}
    </div>
    {error && <p className={styles.error} role="alert">{error}</p>}
  </form>
    {draft.deliveryId && draft.deliveryStatus === "uncertain" &&
      <ReconcileDelivery endpoint={`${prefix}/reminder-deliveries/${draft.deliveryId}`} />}
  </div>;
}

function ReconcileDelivery({ endpoint }: { endpoint: string }) {
  const router = useRouter();
  const [messageId, setMessageId] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function showMessageId() {
    setPending(true);
    setError("");
    try {
      const response = await fetch(endpoint);
      if (!response.ok) throw new Error();
      const result = await response.json();
      setMessageId(result.messageId ?? "No message ID was recorded.");
    } catch { setError("Unable to load the delivery reference."); }
    finally { setPending(false); }
  }

  async function reconcile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setPending(true);
    setError("");
    try {
      await mutate(`${endpoint}/reconcile`, "POST", { result: fields.get("result"), evidence: fields.get("evidence") });
      router.refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to record the delivery outcome."); }
    finally { setPending(false); }
  }

  return <form className={styles.reconcile} onSubmit={reconcile} aria-label="Reconcile reminder delivery">
    <p>Look up this email with your mail provider before recording the outcome.</p>
    {messageId ? <code className="break-all">{messageId}</code> :
      <button type="button" disabled={pending} onClick={showMessageId}>Show message ID</button>}
    <label className="grid gap-1">Provider outcome
      <select name="result" required defaultValue="" disabled={pending}>
        <option value="" disabled>Select a confirmed outcome</option>
        <option value="delivered">Accepted for delivery</option>
        <option value="not_delivered">Confirmed not accepted</option>
      </select>
    </label>
    <label className="grid gap-1">Provider evidence reference
      <input name="evidence" required maxLength={120} pattern="[A-Za-z0-9_.\-]+" disabled={pending} />
    </label>
    <button className="primary" type="submit" disabled={pending}>Record outcome</button>
    {error && <p role="alert">{error}</p>}
  </form>;
}
