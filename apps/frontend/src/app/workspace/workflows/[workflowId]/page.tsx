import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { backendQuery } from "../../../auth-server";
import { workspaceAccess } from "../../workspace-server";
import { rupees } from "../../invoices/receivables";
import { CancelExecution, WorkflowActions, WorkflowEditor } from "../workflow-controls";
import { describeNode, errors, eventLabels, executionStatuses, valueLabel, workflowApi, workflowDate, workflowPath,
  type Catalog, type Definition, type Execution, type ExecutionDetail, type PageOf, type SavedWorkflow } from "../workflow-data";
import styles from "../workflows.module.css";

const idShape = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const tabs = { builder: "Rule builder", history: "Execution history", versions: "Versions" };
const outputLabels: Record<string, string> = {
  title: "Report", asOf: "As of", openInvoices: "Open invoices", overdueInvoices: "Overdue invoices",
  outstandingPaise: "Outstanding balance", overduePaise: "Overdue balance", draftId: "Reminder draft",
  taskId: "Action Center task", scheduledOn: "Follow-up date", score: "Risk score", category: "Risk category",
  approvalRequestId: "Approval", deliveryId: "Delivery", attempts: "Attempts", until: "Resume time",
};

async function get<T>(endpoint: string): Promise<T> {
  const response = await backendQuery(endpoint);
  if (response.status === 401) redirect("/sign-in");
  if (response.status === 403 || response.status === 404) notFound();
  if (!response.ok) throw new Error("Could not load workflow data");
  return response.json();
}

function LogData({ data }: { data: Record<string, unknown> }) {
  const fields = Object.entries(data).filter(([key]) => Object.hasOwn(outputLabels, key));
  if (!fields.length) return null;
  return <dl className={styles.fields}>{fields.map(([key, value]) => <div key={key}>
    <dt className="text-muted">{outputLabels[key]}</dt>
    <dd>{key.endsWith("Paise") ? rupees(String(value)) : key === "until" ? workflowDate(String(value))
      : key === "taskId" ? <Link className={styles.link} href={"/workspace/action-center/" + String(value)}>Open task</Link>
      : key === "draftId" ? <Link className={styles.link} href={"/workspace/ai-collection?tab=drafts&draft=" + String(value)}>Open draft</Link>
      : key === "approvalRequestId" ? <Link className={styles.link} href={"/workspace/approvals/" + String(value)}>Open approval</Link>
      : value === null ? "Unavailable" : String(value)}</dd>
  </div>)}</dl>;
}

async function History({ endpoint, path, search, catalog }: {
  endpoint: string; path: string; search: Record<string, string | undefined>; catalog: Catalog;
}) {
  const status = catalog.statuses.includes(search.status ?? "") ? search.status : undefined;
  const query = new URLSearchParams();
  if (status) query.set("status", status);
  if (search.after && idShape.test(search.after)) query.set("after", search.after);
  const selected = search.execution && idShape.test(search.execution) ? search.execution : undefined;
  const [history, detail] = await Promise.all([
    get<PageOf<Execution>>(endpoint + "/executions?" + query),
    selected ? get<ExecutionDetail>(endpoint + "/executions/" + selected) : undefined,
  ]);
  const pageQuery = new URLSearchParams(query);
  pageQuery.set("tab", "history");
  const next = new URLSearchParams(pageQuery);
  if (history.nextCursor) next.set("after", history.nextCursor);
  return <>
    <section className={`surface ${styles.card} ${styles.stack}`}>
      <div className={styles.header}><h2>Execution history</h2>
        <form className={styles.actions} action={path}>
          <input type="hidden" name="tab" value="history" />
          <label className={styles.field}>Status<select name="status" defaultValue={status ?? ""}>
            <option value="">All statuses</option>
            {catalog.statuses.map((value) => <option key={value} value={value}>{executionStatuses[value]}</option>)}
          </select></label><button className="secondary">Filter</button>
        </form></div>
      {!history.items.length && <p className="text-muted">No executions match this view.</p>}
      <ul className={styles.rows}>{history.items.map((run) => <li className={styles.row} key={run.id}>
        <Link href={path + "?" + new URLSearchParams({ ...Object.fromEntries(pageQuery), execution: run.id }) + "#execution-detail"}
          className={styles.link}><time dateTime={run.createdAt}>{workflowDate(run.createdAt)}</time></Link>
        <span>{executionStatuses[run.status]} · Version {run.version}</span>
        {run.error ? <span>{errors[run.error] ?? valueLabel(run.error)}</span>
          : run.approvalRequestId && <Link className={styles.link} href={"/workspace/approvals/" + run.approvalRequestId}>Open approval</Link>}
      </li>)}</ul>
      {history.nextCursor && <div><Link className="secondary" href={path + "?" + next}>Older executions</Link></div>}
    </section>
    {detail && <section id="execution-detail" className={`surface ${styles.card} ${styles.stack}`}>
      <div className={styles.header}><h2>Execution detail</h2>
        <span className="status-tag">{executionStatuses[detail.status]}</span></div>
      <div className={styles.actions}>
        {detail.invoiceId && <Link className={styles.link} href={"/workspace/invoices?invoice=" + detail.invoiceId}>Open invoice</Link>}
        {detail.customerId && <Link className={styles.link} href={"/workspace/customers/" + detail.customerId}>Open customer</Link>}
        {detail.approvalRequestId && <Link className={styles.link} href={"/workspace/approvals/" + detail.approvalRequestId}>Open approval</Link>}
      </div>
      {detail.error && <p>{errors[detail.error] ?? valueLabel(detail.error)}</p>}
      {["queued", "running", "waiting_approval"].includes(detail.status) &&
        <CancelExecution endpoint={endpoint + "/executions/" + detail.id} />}
      <ol className={styles.timeline}>{detail.log.map(({ at, step, event, data }, index) => <li key={index}>
        <strong>{eventLabels[event] ?? catalog.steps[event]?.label ?? valueLabel(event)}</strong>
        <p className="text-muted"><time dateTime={at}>{workflowDate(at)}</time>
          {event !== "conditions_matched" && event !== "conditions_skipped" && " · Step " + (step + 1)}</p>
        {data && <LogData data={data} />}
        {Array.isArray(data?.matches) && data.matches.length > 0 && <p>{data.matches.filter(Boolean).length} of {data.matches.length} conditions matched.</p>}
      </li>)}</ol>
    </section>}
  </>;
}

async function Versions({ endpoint, path, before, catalog }: { endpoint: string; path: string; before?: string; catalog: Catalog }) {
  const versions = await get<{ items: { version: number; definition: Definition; createdAt: string }[]; nextVersion: number | null }>(
    endpoint + "/versions" + (before && /^[1-9][0-9]{0,8}$/.test(before) ? "?before=" + before : ""));
  return <section className={`surface ${styles.card} ${styles.stack}`}><h2>Saved versions</h2>
    {versions.items.map(({ version, definition, createdAt }) => <details className={styles.node} key={version}>
      <summary>Version {version} · {definition.name} · <time dateTime={createdAt}>{workflowDate(createdAt)}</time></summary>
      <p>{describeNode(definition.trigger, catalog.triggers, catalog.managers)}</p>
      {definition.conditions.length > 0 && <ul>{definition.conditions.map((condition, index) =>
        <li key={index}>{describeNode(condition, catalog.conditions, catalog.managers)}</li>)}</ul>}
      <ol>{definition.steps.map((step, index) =>
        <li key={index}>{index + 1}. {describeNode(step, catalog.steps, catalog.managers)}</li>)}</ol>
    </details>)}
    {versions.nextVersion && <div><Link className="secondary" href={path + "?tab=versions&before=" + versions.nextVersion}>Older versions</Link></div>}
  </section>;
}

export default async function WorkflowPage({ params, searchParams }: {
  params: Promise<{ workflowId: string }>; searchParams: Promise<Record<string, string | undefined>>;
}) {
  const [{ activeId, canManage }, { workflowId }, search] = await Promise.all([workspaceAccess("workflows"), params, searchParams]);
  if (!activeId || !canManage) notFound();
  const endpoint = workflowApi(activeId);
  if (workflowId === "new") return <section className={styles.page}>
    <Link className={styles.link} href={workflowPath}>Back to workflows</Link>
    <h1 className="workspace-title">New workflow</h1>
    <WorkflowEditor key={activeId + ":" + (search.template ?? "")} endpoint={endpoint}
      catalog={await get<Catalog>(endpoint + "/catalog")} template={typeof search.template === "string" ? search.template : undefined} />
  </section>;
  if (!idShape.test(workflowId)) notFound();
  const api = endpoint + "/" + workflowId;
  const path = workflowPath + "/" + workflowId;
  const [workflow, catalog] = await Promise.all([get<SavedWorkflow>(api), get<Catalog>(endpoint + "/catalog")]);
  const tab = search.tab === "history" || search.tab === "versions" ? search.tab : "builder";
  return <section className={styles.page}>
    <Link className={styles.link} href={workflowPath}>Back to workflows</Link>
    <header className={styles.header}><div><h1 className="workspace-title">{workflow.name}</h1>
      <div className={styles.tags}><span className="status-tag" data-tone={workflow.active ? "green" : undefined}>
        {workflow.active ? "Active" : "Inactive"}</span><span>Version {workflow.version}</span>
        {workflow.nextAt && <span>Next run <time dateTime={workflow.nextAt}>{workflowDate(workflow.nextAt)}</time></span>}</div>
    </div><WorkflowActions endpoint={endpoint} workflow={workflow} /></header>
    <nav className={styles.actions} aria-label="Workflow views">{Object.entries(tabs).map(([key, label]) =>
      <Link className={tab === key ? "primary" : "secondary"} aria-current={tab === key ? "page" : undefined} key={key}
        href={path + (key === "builder" ? "" : "?tab=" + key)}>{label}</Link>)}</nav>
    {tab === "builder" && <WorkflowEditor key={activeId + ":" + workflow.id} endpoint={endpoint} catalog={catalog} saved={workflow} />}
    {tab === "history" && <History endpoint={api} path={path} search={search} catalog={catalog} />}
    {tab === "versions" && <Versions endpoint={api} path={path} before={search.before} catalog={catalog} />}
  </section>;
}
