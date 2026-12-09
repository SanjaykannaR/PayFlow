"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import {
  caseRef, categories, channels, evidenceKinds, outcomes, parseRupees, path, priorities, rupees, statuses, strategies,
  type Activity, type Brief, type CaseDetail,
} from "./dispute-data";
import styles from "./disputes.module.css";

function useRequest() {
  const router = useRouter();
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  async function post<T = object>(endpoint: string, body: object, message?: string): Promise<T | undefined> {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    setNotice("");
    try {
      const multipart = body instanceof FormData;
      const response = await fetch(endpoint, { method: "POST",
        ...(multipart ? { body } : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(typeof result?.message === "string" ? result.message : "The request could not be completed.");
      if (message) { setNotice(message); router.refresh(); }
      return result as T;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The request could not be completed.");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  return { post, router, pending, error, notice, setError, setNotice };
}
function Feedback({ state }: { state: ReturnType<typeof useRequest> }) {
  return <>{state.error && <p role="alert">{state.error}</p>}{state.notice && <p role="status">{state.notice}</p>}</>;
}
function options(values: Record<string, string>) {
  return Object.entries(values).map(([key, label]) => <option key={key} value={key}>{label}</option>);
}
function dataOf(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
  return new FormData(event.currentTarget);
}

export function OpenCase({ endpoint, invoices, selected }: { endpoint: string; selected?: string;
  invoices: { id: string; number: string; balancePaise: string; customerName?: string }[] }) {
  const request = useRequest();
  const [invoiceId, setInvoice] = useState(selected ?? "");
  const invoice = invoices.find(({ id }) => id === invoiceId);
  return <form aria-label="Open a dispute" className={styles.form} onSubmit={async (event) => {
    const data = dataOf(event);
    try {
      const amount = data.get("amount");
      const result = await request.post<{ id: string }>(endpoint, { invoiceId, reason: data.get("reason"),
        category: data.get("category"), priority: data.get("priority"), ...(amount ? { amountPaise: parseRupees(amount) } : {}),
      });
      if (result) request.router.push(path + "/" + result.id);
    } catch (error) { request.setError((error as Error).message); }
  }}>
    <div className={styles.fields}>
      <label className={styles.field}>Invoice<select value={invoiceId} onChange={(event) => setInvoice(event.target.value)} required>
        <option value="">Choose an issued invoice</option>
        {invoices.map(({ id, number, balancePaise, customerName }) => <option key={id} value={id}>
          {number}{customerName ? " · " + customerName : ""} · {rupees(balancePaise)}
        </option>)}</select></label>
      <label className={styles.field}>Disputed amount (₹)<input name="amount" inputMode="decimal" placeholder="Full outstanding balance" /></label>
      <label className={styles.field}>Category<select name="category" defaultValue="other">{options(categories)}</select></label>
      <label className={styles.field}>Priority<select name="priority" defaultValue="normal">{options(priorities)}</select></label>
    </div>
    {invoice && <p className="text-muted">Outstanding balance {rupees(invoice.balancePaise)}.</p>}
    <label className={styles.field}>Dispute reason<textarea rows={3} name="reason" maxLength={1000} required /></label>
    <div><button className="primary" disabled={request.pending || !invoice}>Open dispute</button></div><Feedback state={request} />
  </form>;
}

export function CaseActions({ endpoint, dispute }: { endpoint: string; dispute: CaseDetail }) {
  const change = useRequest();
  const assignment = useRequest();
  const [status, setStatus] = useState("");
  const [outcome, setOutcome] = useState("other");
  if (!dispute.canManage) return null;
  return <section className={`surface ${styles.card} ${styles.stack}`}>
    <h2>Manage case</h2>
    {dispute.allowedStatuses.length > 0 && dispute.status !== "resolved" &&
      <form aria-label="Set assignee and priority" className={styles.form} onSubmit={async (event) => {
        const input = dataOf(event);
        await assignment.post(endpoint + "/assign", { version: dispute.version, priority: input.get("priority"),
          assignee: input.get("assignee") || null }, "Assignment and priority saved.");
      }}>
        <div className={styles.fields}><label className={styles.field}>Assigned team member<select name="assignee" defaultValue={dispute.assignee ?? ""}>
          <option value="">Unassigned</option>
          {dispute.members.map(({ id, name }) => <option value={id} key={id}>{name}</option>)}</select></label>
          <label className={styles.field}>Priority<select name="priority" defaultValue={dispute.priority}>{options(priorities)}</select></label></div>
        <div><button className="secondary" disabled={assignment.pending}>Save assignment</button></div><Feedback state={assignment} />
      </form>}
    {dispute.allowedStatuses.length > 0 && <form aria-label="Update dispute lifecycle" className={styles.form} onSubmit={async (event) => {
      const data = dataOf(event);
      try {
        const updated = await change.post(endpoint + "/transition", { version: dispute.version, status, note: data.get("note"),
          ...(status === "resolved" ? { outcome } : {}),
          ...(status === "resolved" && outcome === "agreement" ? { agreedPaise: parseRupees(data.get("agreed")), dueOn: data.get("dueOn") } : {}),
        }, "Case status updated.");
        if (updated) { setStatus(""); setOutcome("other"); }
      } catch (error) { change.setError((error as Error).message); }
    }}>
      <label className={styles.field}>Next status<select value={status} onChange={(event) => setStatus(event.target.value)} required>
        <option value="">Choose a status</option>
        {dispute.allowedStatuses.filter((item) => item !== "rejected").map((item) => <option key={item} value={item}>{statuses[item]}</option>)}
      </select></label>
      {status === "resolved" && <label className={styles.field}>Resolution outcome<select value={outcome} onChange={(event) => setOutcome(event.target.value)}>
        {options(outcomes)}</select></label>}
      {status === "resolved" && outcome === "agreement" && <div className={styles.fields}>
        <label className={styles.field}>Agreed principal (₹)<input name="agreed" required inputMode="decimal" /></label>
        <label className={styles.field}>Agreed payment date<input name="dueOn" type="date" required /></label>
      </div>}
      {status === "resolved" && <p className="text-muted">Record the decision here. Post receipts and invoice adjustments in their ledger workflows.</p>}
      <label className={styles.field}>Transition note<textarea name="note" maxLength={1000} rows={3} required /></label>
      <div><button className="primary" disabled={change.pending}>Update case status</button></div><Feedback state={change} />
    </form>}
  </section>;
}

export function EvidenceUpload({ endpoint }: { endpoint: string }) {
  const state = useRequest();
  return <form className={styles.form} aria-label="Upload case evidence" onSubmit={async (event) => {
    const form = event.currentTarget;
    if (await state.post(endpoint + "/evidence", dataOf(event), "Evidence uploaded.")) form.reset();
  }}>
    <div className={styles.fields}>
      <label className={styles.field}>Evidence type<select name="kind" defaultValue="other">{options(evidenceKinds)}</select></label>
      <label className={styles.field}>Evidence file<input type="file" name="file" accept=".pdf,.png,.jpg,.jpeg" required /></label>
    </div>
    <label className={styles.field}>Factual annotation<textarea name="summary" maxLength={600} rows={2} /></label>
    <p className="text-muted">PDF, PNG, or JPEG, up to 2 MB per file.</p>
    <div><button className="secondary" disabled={state.pending}>Upload evidence</button></div><Feedback state={state} />
  </form>;
}

export function ActivityForm({ endpoint }: { endpoint: string }) {
  const state = useRequest();
  const [kind, selectKind] = useState("note");
  return <form className={styles.form} aria-label="Log case activity" onSubmit={async (event) => {
    const form = event.currentTarget;
    const data = dataOf(event);
    if (await state.post(endpoint + "/activity", { kind, body: data.get("body"), ...(kind !== "note" ? { channel: data.get("channel") } : {}) },
      "Activity recorded.")) form.reset();
  }}>
    <div className={styles.fields}>
      <label className={styles.field}>Record type<select value={kind} onChange={(event) => selectKind(event.target.value)}>
        <option value="note">Internal note</option><option value="inbound">Received communication</option><option value="outbound">Sent communication record</option>
      </select></label>
      {kind !== "note" && <label className={styles.field}>Channel<select name="channel">{options(channels)}</select></label>}
    </div>
    <label className={styles.field}>Activity details<textarea name="body" required maxLength={4000} rows={3} /></label>
    <div><button className="secondary" disabled={state.pending}>Log activity</button></div><Feedback state={state} />
  </form>;
}

export function CorrespondenceApproval({ endpoint, activity, version, canManage }: {
  endpoint: string; activity: Activity; version: number; canManage: boolean;
}) {
  const state = useRequest();
  if (activity.kind !== "draft") return null;
  return <div className={styles.stack}>
    <p>{activity.approvalCurrent ? "Approved for manual use" : activity.approvedAt ? "Approval is no longer current" : "Awaiting manager approval"}
      {activity.approvedBy && " · " + activity.approvedBy}</p>
    <div className={styles.actions}>
      {canManage && !activity.approvedAt && <button type="button" className="secondary" disabled={state.pending}
        onClick={() => void state.post(endpoint + "/drafts/" + activity.id + "/approve", { version }, "Case correspondence approved.")}>Approve correspondence</button>}
      {activity.approvalCurrent && <button type="button" className="secondary" onClick={async () => {
        try {
          await navigator.clipboard.writeText("To: " + activity.recipient + "\nSubject: " + activity.subject + "\n\n" + activity.body);
          state.setNotice("Approved correspondence copied.");
        } catch { state.setError("Clipboard unavailable. Select and copy the approved text."); }
      }}>Copy approved draft</button>}
    </div><Feedback state={state} />
  </div>;
}

export function DisputeAssistant({ endpoint, dispute, active }: { endpoint: string; dispute: CaseDetail; active: boolean }) {
  const ai = useRequest();
  const save = useRequest();
  const [brief, setBrief] = useState<Brief>();
  const [suggested, setSuggested] = useState(false);
  const [showForm, setShowForm] = useState(false);
  return <section className={`surface ${styles.card} ${styles.stack}`}>
    <div className={styles.header}><h2>Dispute assistant</h2>
      {dispute.canOperate && dispute.aiEnabled && <button type="button" className="secondary" disabled={ai.pending} onClick={async () => {
        const result = await ai.post<Brief>(endpoint + "/assistant", {});
        if (result) { setBrief(result); setSuggested(false); }
      }}>{ai.pending ? "Preparing brief…" : "Generate case brief"}</button>}</div>
    <p className="text-muted">The assistant uses evidence types and record references. Review the underlying documents before acting.</p>
    {!dispute.aiEnabled && <p>AI assistance is unavailable for this workspace.</p>}
    <Feedback state={ai} />
    {brief && <div className={styles.stack}>
      <h3>Factual case summary</h3>
      <p>{caseRef(brief.facts.caseNumber)} · Invoice {brief.facts.invoiceNumber} · {rupees(brief.facts.disputedPaise)} disputed outstanding</p>
      <p>{brief.facts.reason}</p>
      <h3>Evidence review · {brief.facts.evidenceCount} records</h3>
      <ul className={styles.rows}>{brief.evidence.map(({ id, name, kind, annotation }) => <li key={id}>
        <strong>{evidenceKinds[kind]}</strong> · {name}{annotation && <p>{annotation}</p>}</li>)}</ul>
      <p>{brief.missing.length ? "Check for missing evidence such as " + brief.missing.map((kind) => evidenceKinds[kind]).join(", ") : "The selected review did not flag a missing evidence type."}</p>
      <h3>Proposed escalation checklist</h3>
      <ul className={styles.rows}>{brief.checklist.map((step) => <li key={step}>{step}</li>)}</ul>
      {active && dispute.canOperate && <div><button type="button" className="secondary" onClick={() => {
        setSuggested(true); setShowForm(true);
      }}>Review suggested draft</button></div>}
    </div>}
    {active && dispute.canOperate && !showForm && <div><button type="button" className="secondary" onClick={() => setShowForm(true)}>Write case correspondence</button></div>}
    {active && dispute.canOperate && showForm && <form key={String(suggested)} className={styles.form} aria-label="Case correspondence draft"
      onSubmit={async (event) => {
        const data = dataOf(event);
        if (await save.post(endpoint + "/drafts", { subject: data.get("subject"), body: data.get("body"), strategy: data.get("strategy") },
          "Draft saved for approval.")) setShowForm(false);
      }}>
      <h3>Prepare correspondence</h3>
      <label className={styles.field}>Strategy<select name="strategy" defaultValue={suggested ? brief?.communication.strategy : undefined}>{options(strategies)}</select></label>
      <label className={styles.field}>Subject<input name="subject" required maxLength={200} defaultValue={suggested ? brief?.communication.subject : ""} /></label>
      <label className={styles.field}>Message<textarea name="body" required rows={6} maxLength={4000}
        defaultValue={suggested ? brief?.communication.body : ""} /></label>
      <div><button className="primary" disabled={save.pending}>Save draft for approval</button></div>
    </form>}
    <Feedback state={save} />
  </section>;
}
