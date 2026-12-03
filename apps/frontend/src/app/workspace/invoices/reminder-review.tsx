"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";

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

  return <details className="rounded-md border border-slate-200 p-3" onToggle={(event) => {
    if (event.currentTarget.open && events === null && !pending) void load();
  }}>
    <summary className="cursor-pointer">{dateTime.format(new Date(run.createdAt))} · {run.status}</summary>
    {pending && <p role="status">Loading history…</p>}
    {error && <p role="alert">{error} <button type="button" onClick={() => void load()}>Try again</button></p>}
    {events && <ul className="mt-2 grid gap-2">
      {[...events].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((event) => <li key={event.id}>
        {dateTime.format(new Date(event.createdAt))} · {event.action.replace(/^collections\./, "").replaceAll("_", " ")}
        {event.metadata.reason && ` (${event.metadata.reason.replaceAll("_", " ")})`}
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
      {pending ? "Drafting…" : "Draft reminder"}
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

  return <div className="grid gap-3 rounded-md border border-slate-200 p-4"><form onSubmit={review}
    className="grid min-w-0 gap-3" aria-label="Review reminder draft">
    <div className="flex flex-wrap justify-between gap-2">
      <p className="min-w-0 break-all"><strong>Recipient</strong> {draft.recipient}</p>
      <p>Revision {draft.revision} · {draft.status === "approved" ? "Approved" : draft.status === "needs_revision" ? "Needs revision" : "Awaiting approval"}</p>
    </div>
    {draft.status === "needs_revision" && <p>Save a revision to use the customer’s current billing email.</p>}
    <label className="grid gap-1">Subject
      <input value={subject} onChange={(event) => setSubject(event.target.value)} required maxLength={200} disabled={pending || locked} />
    </label>
    <label className="grid gap-1">Message
      <textarea className="rounded-md border border-slate-300 p-2 focus-visible:outline-2 focus-visible:outline-blue-700"
        value={body} onChange={(event) => setBody(event.target.value)} required maxLength={4000} rows={6} disabled={pending || locked} />
    </label>
    <div className="flex flex-wrap gap-3">
      <button className="primary" type="submit" value="save" disabled={pending || locked || (!dirty && draft.status !== "needs_revision")}>
        Save revision
      </button>
      <button className="primary" type="submit" value="approve" disabled={pending || locked || dirty || draft.status !== "draft"}>
        Approve revision
      </button>
      {draft.approvalId && !draft.deliveryId && <button className="primary" type="submit" value="send" disabled={pending || dirty}>
        Queue approved email
      </button>}
      {draft.deliveryStatus && <p role="status">Delivery {draft.deliveryStatus}</p>}
      {(draft.deliveryStatus === "queued" || draft.deliveryStatus === "sending" || draft.deliveryStatus === "uncertain") &&
        <button type="button" onClick={() => router.refresh()}>Refresh delivery status</button>}
    </div>
    {error && <p role="alert">{error}</p>}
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

  return <form className="grid gap-2" onSubmit={reconcile} aria-label="Reconcile reminder delivery">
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
