"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { parseRupees, rupeeInput, rupees } from "../invoices/receivables";
import { actionPath, actionTime, type CashPlan, type Notices, type TaskDetail } from "./action-data";
import styles from "./action-center.module.css";

function useActionSubmit() {
  const router = useRouter();
  const busy = useRef(false);
  const retry = useRef<{ request: string; key: string } | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function submit(path: string, payload: object, replay = false) {
    if (busy.current) return false;
    busy.current = true;
    setPending(true);
    setError("");
    try {
      const body = JSON.stringify(payload);
      const request = path + body;
      if (retry.current?.request !== request) retry.current = { request, key: crypto.randomUUID() };
      const response = await fetch(path, { method: "POST", body, headers: {
        "Content-Type": "application/json", ...(replay ? { "Idempotency-Key": retry.current.key } : {}),
      } });
      if (!response.ok) {
        const error = await response.json().catch(() => null);
        throw new Error(error?.message ?? "The action could not be saved.");
      }
      retry.current = undefined;
      router.refresh();
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The action could not be saved.");
      return false;
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  return { submit, pending, error, setError };
}

export function TaskActions({ endpoint, task }: { endpoint: string; task: TaskDetail }) {
  const [kind, select] = useState("");
  const { submit, pending, error } = useActionSubmit();
  if (!task.conditionActive || !["open", "in_progress", "snoozed"].includes(task.status)) return null;
  const assignable = task.canManage ? task.members.some((member) => member.id !== task.assignee) : !task.assignee;
  if (!task.canOperate && !assignable) return <p>Ask a manager to assign this task to you.</p>;
  const tomorrow = new Date(Date.parse(task.today) + 86_400_000).toISOString().slice(0, 10);
  const lastSnooze = new Date(Date.parse(task.today) + 30 * 86_400_000).toISOString().slice(0, 10);
  return <section className={`surface ${styles.card} ${styles.stack}`}>
    <h2>Update task</h2>
    <form className={styles.form} onSubmit={async (event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const result = await submit(endpoint + "/actions", { version: task.version, kind,
        ...(kind === "assign" ? { assignee: task.canManage ? data.get("assignee") : task.viewer } : {}),
        ...(kind === "snooze" ? { until: data.get("until") } : {}),
        ...(kind === "dismiss" ? { reason: data.get("reason") } : {}),
      }, true);
      if (result) select("");
    }}>
      <label>Action<select value={kind} disabled={pending} required onChange={(event) => select(event.target.value)}>
        <option value="">Choose an action</option>
        {assignable && <option value="assign">{task.canManage ? task.assignee ? "Reassign" : "Assign" : "Assign to me"}</option>}
        {task.canOperate && <>
          {task.status !== "in_progress" && <option value="start">Mark in progress</option>}
          <option value="complete">Complete</option><option value="snooze">Snooze</option><option value="dismiss">Dismiss</option>
        </>}
      </select></label>
      {kind === "assign" && task.canManage && <label>Team member<select name="assignee" required defaultValue="">
        <option value="">Choose a team member</option>
        {task.members.filter((member) => member.id !== task.assignee).map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
      </select></label>}
      {kind === "snooze" && <label>Snooze until<input type="date" name="until" min={tomorrow} max={lastSnooze} required /></label>}
      {kind === "dismiss" && <label>Dismissal reason<textarea name="reason" maxLength={500} rows={3} required /></label>}
      <div className={styles.actions}>
        <button className="primary" disabled={!kind || pending}>Save action</button>
        {task.canOperate && !task.aiRecommendation && <button type="button" className="secondary" disabled={pending}
          onClick={() => void submit(endpoint + "/recommendation", {})}>Request AI recommendation</button>}
      </div>
    </form>
    {pending && <p role="status">Saving task…</p>}{error && <p role="alert">{error}</p>}
  </section>;
}

export function CashPlanForm({ endpoint, plan }: { endpoint: string; plan: CashPlan | null }) {
  const { submit, pending, error, setError } = useActionSubmit();
  if (plan && "source" in plan) return <section id="cash-plan" className={`surface ${styles.card} ${styles.stack}`}>
    <h2>Seven-day cash plan</h2>
    <Link className={styles.link} href="/workspace/cash-flow?days=7">View the active Cash Flow forecast</Link>
  </section>;
  return <section id="cash-plan" className={`surface ${styles.card} ${styles.stack}`}>
    <h2>Seven-day cash plan</h2>
    <p className="text-muted">Add current available cash and planned outflows to estimate your cash position in seven days. Inputs expire after 24 hours.</p>
    {plan && <p>{plan.fresh
      ? `Net receipts since snapshot ${rupees(plan.netReceiptsPaise)} · Expected receipts ${rupees(plan.inflowPaise)} · Projected cash ${rupees(plan.projectedPaise)}`
      : "Update the snapshot to resume shortage monitoring."}{" · "}<time dateTime={plan.updatedAt}>{actionTime(plan.updatedAt)}</time></p>}
    <form className={styles.fields} onSubmit={(event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      try {
        void submit(endpoint, { cashPaise: parseRupees(String(data.get("cash"))), outflowsPaise: parseRupees(String(data.get("outflows"))) });
      } catch (cause) { setError(cause instanceof Error ? cause.message : "Enter valid rupee amounts."); }
    }}>
      <label>Available cash (₹)<input name="cash" inputMode="decimal" required defaultValue={plan ? rupeeInput(plan.cashPaise) : ""} /></label>
      <label>Planned outflows (₹)<input name="outflows" inputMode="decimal" required defaultValue={plan ? rupeeInput(plan.outflowsPaise) : ""} /></label>
      <button className="secondary" disabled={pending}>Save cash plan</button>
    </form>
    {error && <p role="alert">{error}</p>}
  </section>;
}

const noticeLabels: Record<string, string> = { assigned: "Assigned to you", reassigned: "Reassigned to you", resolved: "Condition resolved", snooze_ended: "Snooze ended" };
export function Notifications({ endpoint, notices }: { endpoint: string; notices: Notices }) {
  const { submit, pending, error } = useActionSubmit();
  return <details className={`surface ${styles.card} ${styles.stack}`}>
    <summary>Notifications{notices.unread ? " · " + notices.unread + " unread" : ""}</summary>
    {notices.items.length ? <ul className={styles.timeline}>{notices.items.map((notice) => <li key={notice.id} className={styles.actions}>
      <div><Link className={styles.link} href={actionPath + "/" + notice.taskId}>{notice.title}</Link>
        <p>{noticeLabels[notice.kind]} · <time dateTime={notice.createdAt}>{actionTime(notice.createdAt)}</time></p></div>
      {!notice.readAt && <button type="button" className="secondary" disabled={pending}
        onClick={() => void submit(endpoint + "/read", { id: notice.id })}>Mark read</button>}
    </li>)}</ul> : <p>No task notifications yet.</p>}
    {error && <p role="alert">{error}</p>}
  </details>;
}
