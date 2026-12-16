import Link from "next/link";
import { Plus, Workflow as WorkflowIcon } from "lucide-react";
import { notFound, redirect } from "next/navigation";
import { backendQuery } from "../../auth-server";
import { workspaceAccess } from "../workspace-server";
import { workflowApi, workflowDate, workflowPath, type Catalog, type PageOf, type Workflow } from "./workflow-data";
import styles from "./workflows.module.css";

const metrics = [
  ["Active workflows", "active"], ["Inactive workflows", "inactive"], ["Successful executions", "succeeded"],
  ["Failed executions", "failed"], ["Pending approvals", "approvals"], ["Scheduled executions", "scheduled"],
] as const;

export default async function WorkflowsPage({ searchParams }: { searchParams: Promise<{ after?: string }> }) {
  const [{ activeId, canManage }, { after }] = await Promise.all([workspaceAccess("workflows"), searchParams]);
  if (!activeId) return <section className={styles.page}><h1 className="workspace-title">Workflows</h1>
    <p>Select an organization to open its workflows.</p></section>;
  if (!canManage) notFound();
  const endpoint = workflowApi(activeId);
  const query = typeof after === "string" && /^[0-9a-f-]{36}$/i.test(after) ? "?after=" + after : "";
  const [list, rules] = await Promise.all([backendQuery(endpoint + query), backendQuery(endpoint + "/catalog")]);
  if (list.status === 401) redirect("/sign-in");
  if (list.status === 403) notFound();
  if (!list.ok || !rules.ok) throw new Error("The workflow workspace could not be loaded");
  const result: PageOf<Workflow> & { dashboard: Record<typeof metrics[number][1], number> } = await list.json();
  const catalog: Catalog = await rules.json();
  return <section className={styles.page}>
    <header className={styles.header}>
      <div><h1 className="workspace-title">Workflows</h1>
        <p className="workspace-subtitle">Automate receivables tasks, approvals, and reporting.</p></div>
      <Link className="primary" href={workflowPath + "/new"}><Plus size={18} aria-hidden="true" /> New workflow</Link>
    </header>
    <dl className={styles.metrics}>{metrics.map(([label, key]) => <div className={`surface ${styles.card}`} key={key}>
      <dt>{label}</dt><dd>{result.dashboard[key]}</dd></div>)}</dl>
    <section className={`surface ${styles.card} ${styles.stack}`}>
      <h2>Organization workflows</h2>
      {!result.items.length && <p className="text-muted">Create a workflow or start with a template.</p>}
      <ul className={styles.rows}>{result.items.map((workflow) => <li className={styles.row} key={workflow.id}>
        <div><Link className={styles.link} href={workflowPath + "/" + workflow.id}>{workflow.name}</Link>
          <p className="text-muted">{catalog.triggers[workflow.trigger]?.label}</p></div>
        <div className={styles.tags}><span className="status-tag" data-tone={workflow.active ? "green" : undefined}>
          {workflow.active ? "Active" : "Inactive"}</span><span>Version {workflow.version}</span></div>
        {workflow.nextAt ? <p>Next run <time dateTime={workflow.nextAt}>{workflowDate(workflow.nextAt)}</time></p>
          : <Link className={styles.link} href={workflowPath + "/" + workflow.id + "?tab=history"}>Execution history</Link>}
      </li>)}</ul>
      <div className={styles.actions}>
        {query && <Link className="secondary" href={workflowPath}>First page</Link>}
        {result.nextCursor && <Link className="secondary" href={workflowPath + "?after=" + result.nextCursor}>Next page</Link>}
      </div>
    </section>
    <section className={styles.stack}><h2 className="workspace-title">Templates</h2>
      <div className={styles.metrics}>{catalog.templates.map(({ id, definition, description }) => <article
        className={`surface ${styles.card} ${styles.stack}`} key={id}>
        <h3><WorkflowIcon size={18} aria-hidden="true" /> {definition.name}</h3><p>{description}</p>
        <Link className={styles.link} href={workflowPath + "/new?template=" + id}>Use {definition.name.toLowerCase()} template</Link>
      </article>)}</div>
    </section>
  </section>;
}
