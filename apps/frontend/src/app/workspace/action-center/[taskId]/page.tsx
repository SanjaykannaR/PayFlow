import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { backendQuery } from "../../../auth-server";
import { displayDate, rupees } from "../../invoices/receivables";
import { workspaceAccess } from "../../workspace-server";
import { TaskActions } from "../action-controls";
import { actionPath, actionTime, categories, priorities, sourceFor, statuses, type TaskDetail } from "../action-data";
import styles from "../action-center.module.css";

const events: Record<string, string> = {
  generated: "Task generated", source_updated: "Source condition updated", reopened: "Condition returned",
  condition_cleared: "Condition cleared", assigned: "Assigned", reassigned: "Reassigned", start: "Marked in progress",
  complete: "Completed", dismiss: "Dismissed", snooze: "Snoozed", snooze_ended: "Snooze ended",
  recommendation_saved: "AI recommendation saved",
};

export default async function TaskDetailPage({ params }: { params: Promise<{ taskId: string }> }) {
  const [{ activeId }, { taskId }] = await Promise.all([workspaceAccess(), params]);
  if (!activeId || !/^[a-f0-9-]{36}$/i.test(taskId)) notFound();
  const endpoint = "/api/v1/orgs/" + activeId + "/action-center/tasks/" + taskId;
  const response = await backendQuery(endpoint);
  if (response.status === 401) redirect("/sign-in");
  if (response.status === 404 || response.status === 400) notFound();
  if (!response.ok) return <p role="alert">This task could not be loaded.</p>;
  const task: TaskDetail = await response.json();
  const source = sourceFor(task);
  const assignment = task.history.find((entry) => ["assigned", "reassigned"].includes(entry.action));

  return <section className={styles.page}>
    <Link className="secondary w-fit" href={actionPath}>Back to Action Center</Link>
    <header className={styles.stack}>
      <div className={styles.actions}><span className={styles.priority} data-priority={task.priority}>{priorities[task.priority]}</span>
        <span className="status-tag">{statuses[task.status]}</span><span>{categories[task.category]}</span></div>
      <h1 className="workspace-title">{task.title}</h1><p>{task.description}</p>
    </header>
    <dl className={`surface ${styles.card} ${styles.details}`}>
      <div><dt>Amount</dt><dd>{task.amountPaise === null ? "Unavailable" : rupees(task.amountPaise)}</dd></div>
      <div><dt>Due date</dt><dd>{displayDate(task.dueDate)}</dd></div>
      <div><dt>Assigned to</dt><dd>{task.assignee ? assignment?.assignedName ?? task.assignee : "Unassigned"}</dd></div>
      <div><dt>Priority score</dt><dd>{task.score}/100 · {task.priorityVersion}</dd></div>
      {task.snoozedUntil && <div><dt>Snoozed until</dt><dd>{actionTime(task.snoozedUntil)}</dd></div>}
      <div><dt>Source</dt><dd>{source.href ? <Link className={styles.link} href={source.href}>{source.name}</Link> : source.name}</dd></div>
      {task.customerId && <div><dt>Customer</dt><dd><Link className={styles.link} href={"/workspace/customers/" + task.customerId}>Open customer</Link></dd></div>}
      {task.invoiceId && <div><dt>Invoice</dt><dd><Link className={styles.link} href={"/workspace/invoices?invoice=" + task.invoiceId}>Open invoice</Link></dd></div>}
    </dl>
    <section className={`surface ${styles.card} ${styles.stack}`}>
      <h2>Recommended action</h2><p>{task.recommendedAction}</p>
      {task.aiRecommendation && <p><strong>AI recommendation</strong> {task.aiRecommendation}</p>}
      <p className="text-muted">Priority factors · {task.reasons.join(" · ")}</p>
    </section>
    <TaskActions endpoint={endpoint} task={task} />
    <section className={`surface ${styles.card} ${styles.stack}`}>
      <h2>Task history</h2>
      <ol className={styles.timeline}>{task.history.map((entry) => <li key={entry.id}>
        <strong>{events[entry.action] ?? entry.action}</strong>{entry.assignedName && ["assigned", "reassigned"].includes(entry.action) && " to " + entry.assignedName}
        <p>{entry.actor ?? entry.actorId ?? "System"} · <time dateTime={entry.createdAt}>{actionTime(entry.createdAt)}</time> · Occurrence {entry.episode}</p>
        {entry.note && <p>{entry.note}</p>}
      </li>)}</ol>
    </section>
  </section>;
}
