import Link from "next/link";
import { redirect } from "next/navigation";
import { backendQuery } from "../../auth-server";
import { displayDate, rupees } from "../invoices/receivables";
import { workspaceAccess } from "../workspace-server";
import { CashPlanForm, Notifications } from "./action-controls";
import { actionPath, categories, dueFilters, priorities, sourceFor, statuses, type CashPlan, type Member, type Notices, type Task } from "./action-data";
import styles from "./action-center.module.css";

type Report = { dashboard: Record<"open" | "critical" | "today" | "assigned" | "completed" | "recommendations", number>;
  items: Task[]; nextCursor: string | null; members: Member[] };
const metrics = [
  ["Total open actions", "open"], ["Critical actions", "critical"], ["Actions due today", "today"],
  ["Assigned tasks", "assigned"], ["Completed tasks", "completed"], ["AI recommendations", "recommendations"],
] as const;
const columns = [
  { title: "Open", states: ["open"] }, { title: "In progress", states: ["in_progress"] },
  { title: "Snoozed", states: ["snoozed"] }, { title: "Closed", states: ["completed", "dismissed", "resolved"] },
];

function TaskCard({ task }: { task: Task }) {
  const source = sourceFor(task);
  return <article className={`surface ${styles.card} ${styles.task}`}>
    <div className={styles.actions}>
      <span className={styles.priority} data-priority={task.priority}>{priorities[task.priority]}</span>
      <span className="text-muted">{categories[task.category]}</span>
    </div>
    <h3><Link href={actionPath + "/" + task.id} className={styles.link}>{task.title}</Link></h3>
    <p>{task.description}</p>
    <p className="text-muted">{statuses[task.status]} · Due <time dateTime={task.dueDate}>{displayDate(task.dueDate)}</time>
      {" · "}{task.assignedName ?? "Unassigned"}{task.amountPaise !== null && " · " + rupees(task.amountPaise)}</p>
    {task.aiRecommendation ? <p><strong>AI recommendation</strong> {task.aiRecommendation}</p> : <p>{task.recommendedAction}</p>}
    {source.href && <Link href={source.href} className={`${styles.link} w-fit`}>Open in {source.name}</Link>}
  </article>;
}

export default async function ActionCenterPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ activeId, canManage }, search] = await Promise.all([workspaceAccess(), searchParams]);
  if (!activeId) return <section className={styles.page}><h1 className="workspace-title">Action Center</h1>
    <p>Select an organization to open its task queue.</p></section>;
  const endpoint = "/api/v1/orgs/" + activeId + "/action-center";
  const query = new URLSearchParams();
  const board = search.view === "board";
  const statusLabels = { active: "Active tasks", all: "All statuses", ...statuses };
  for (const [key, values] of Object.entries({ category: categories, priority: priorities, status: statusLabels, due: dueFilters })) {
    const filter = search[key];
    if (typeof filter === "string" && Object.hasOwn(values, filter)) query.set(key, filter);
  }
  if (typeof search.assignee === "string" && /^[a-z0-9_-]{1,160}$/i.test(search.assignee)) query.set("assignee", search.assignee);
  if (typeof search.after === "string" && /^[a-f0-9-]{36}$/i.test(search.after)) query.set("after", search.after);
  const [list, inbox, cash] = await Promise.all([
    backendQuery(endpoint + "?" + query), backendQuery(endpoint + "/notifications"), canManage ? backendQuery(endpoint + "/cash-plan") : null,
  ]);
  if (list.status === 401) redirect("/sign-in");
  const report: Report | null = list.ok ? await list.json() : null;
  const notices: Notices | null = inbox.ok ? await inbox.json() : null;
  const plan: CashPlan | null = cash?.ok ? await cash.json().catch(() => null) : null;
  const base = new URLSearchParams(query);
  base.delete("after");
  const view = new URLSearchParams(base);
  if (board) base.set("view", "board");
  else view.set("view", "board");
  const next = new URLSearchParams(base);
  if (report?.nextCursor) next.set("after", report.nextCursor);

  return <section className={styles.page}>
    <header className={styles.heading}><div><h1 className="workspace-title">Action Center</h1>
      <p className="workspace-subtitle">Review finance tasks and follow up on changes across your organization.</p></div>
      {canManage && <Link href="#cash-plan" className="secondary">Cash plan</Link>}
    </header>
    {report && <dl className={styles.metrics}>{metrics.map(([label, key]) =>
      <div key={key} className={`surface ${styles.card}`}><dt>{label}</dt><dd>{report.dashboard[key]}</dd></div>)}</dl>}
    {notices ? <Notifications endpoint={endpoint + "/notifications"} notices={notices} /> : <p role="alert">Task notifications are unavailable.</p>}
    <div className={styles.heading}><h2 className={styles.title}>Task queue</h2><nav className={styles.actions} aria-label="Task views">
      <Link className={board ? "secondary" : "primary"} aria-current={board ? undefined : "page"}
        href={actionPath + "?" + (board ? view : base)}>List view</Link>
      <Link className={board ? "primary" : "secondary"} aria-current={board ? "page" : undefined}
        href={actionPath + "?" + (board ? base : view)}>Kanban view</Link>
    </nav></div>
    <form method="get" action={actionPath} className={`surface ${styles.card} ${styles.fields}`}>
      {board && <input type="hidden" name="view" value="board" />}
      <label>Priority<select name="priority" defaultValue={query.get("priority") ?? ""}>
        <option value="">All priorities</option>{Object.entries(priorities).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>Category<select name="category" defaultValue={query.get("category") ?? ""}>
        <option value="">All categories</option>{Object.entries(categories).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>Assignee<select name="assignee" defaultValue={query.get("assignee") ?? ""}>
        <option value="">Anyone</option><option value="me">Assigned to me</option><option value="unassigned">Unassigned</option>
        {report?.members.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </select></label>
      <label>Status<select name="status" defaultValue={query.get("status") ?? "active"}>
        {Object.entries(statusLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>Due date<select name="due" defaultValue={query.get("due") ?? ""}>
        <option value="">Any date</option>{Object.entries(dueFilters).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <button className="secondary">Apply filters</button>
    </form>
    {!report ? <p role="alert">The task queue could not be loaded.</p> : !report.items.length ? <p>No tasks match these filters.</p>
      : board ? <div className={styles.board} aria-label="Task board">{columns.map(({ title, states }) => {
        const cards = report.items.filter((task) => states.includes(task.status));
        return <section className={styles.column} key={title} aria-label={title}>
          <h3>{title} <span className="text-muted">({cards.length})</span></h3>
          {cards.length ? cards.map((task) => <TaskCard key={task.id} task={task} />) : <p>No tasks</p>}
        </section>;
      })}</div> : <div className={styles.stack} aria-label="Action tasks">{report.items.map((task) => <TaskCard key={task.id} task={task} />)}</div>}
    {(query.has("after") || report?.nextCursor) && <nav className={styles.actions} aria-label="Task pages">
      {query.has("after") && <Link className="secondary" href={actionPath + "?" + base}>First page</Link>}
      {report?.nextCursor && <Link className="secondary" href={actionPath + "?" + next}>Next page</Link>}
    </nav>}
    {canManage && (cash?.ok ? <CashPlanForm key={plan && "updatedAt" in plan ? plan.updatedAt : activeId}
      endpoint={endpoint + "/cash-plan"} plan={plan} />
      : <p role="alert">The cash plan is unavailable.</p>)}
  </section>;
}
