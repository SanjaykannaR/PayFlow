import Link from "next/link";
import { redirect } from "next/navigation";
import { backendQuery } from "../../auth-server";
import { rupees, type Page } from "../invoices/receivables";
import { workspaceAccess } from "../workspace-server";
import { approvalPath, approvalTime, statuses, types, type ApprovalRow } from "./approval-data";
import { NewRequest } from "./approval-controls";
import styles from "./approvals.module.css";

type Report = Page<ApprovalRow> & {
  dashboard: Record<"pending" | "highPriority" | "approved" | "rejected" | "expired" | "failed", number>;
  legacy: { id: string; type: "reminder" | "formal_communication"; customer: string; number: string }[];
};
const metrics = [
  ["Pending requests", "pending"], ["High-priority requests", "highPriority"], ["Approved requests", "approved"],
  ["Rejected requests", "rejected"], ["Expired requests", "expired"], ["Failed executions", "failed"],
] as const;

export default async function ApprovalPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ activeId, canManage }, search] = await Promise.all([workspaceAccess("approvals"), searchParams]);
  if (!activeId || !canManage) return <section className={styles.page}>
    <h1 className="workspace-title">Approval Center</h1>
    <p>{activeId ? "This module is available to organization owners and admins." : "Select an organization to open the Approval Center."}</p>
  </section>;
  const endpoint = "/api/v1/orgs/" + activeId + "/approval-requests";
  const query = new URLSearchParams();
  if (typeof search.status === "string" && Object.hasOwn(statuses, search.status)) query.set("status", search.status);
  if (typeof search.type === "string" && Object.hasOwn(types, search.type)) query.set("type", search.type);
  if (typeof search.after === "string" && /^[a-f0-9-]{36}$/i.test(search.after)) query.set("after", search.after);
  const response = await backendQuery(endpoint + "?" + query);
  if (response.status === 401) redirect("/sign-in");
  const report: Report | null = response.ok ? await response.json() : null;
  const first = new URLSearchParams(query);
  first.delete("after");
  const next = new URLSearchParams(first);
  if (report?.nextCursor) next.set("after", report.nextCursor);

  return <section className={styles.page}>
    <h1 className="workspace-title">Approval Center</h1>
    <p className="text-muted">Review proposed communications and financial actions, then track execution.</p>
    {report && <dl className={styles.metrics}>{metrics.map(([label, key]) =>
      <div key={key} className={`surface ${styles.card}`}><dt>{label}</dt><dd>{report.dashboard[key]}</dd></div>)}</dl>}
    <form method="get" action={approvalPath} className={`surface ${styles.card} ${styles.filters}`}>
      <label>Status<select name="status" defaultValue={query.get("status") ?? ""}>
        <option value="">All statuses</option>{Object.entries(statuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>Request type<select name="type" defaultValue={query.get("type") ?? ""}>
        <option value="">All types</option>{Object.entries(types).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <button className="secondary">Apply filters</button>
    </form>
    {report ? <>
      {report.items.length > 0 && <section className={`surface ${styles.card} ${styles.stack}`} aria-label="Approval requests">
        <ul className={styles.rows}>{report.items.map((row) => <li key={row.id}>
          <div>
            <Link className={styles.link} href={approvalPath + "/" + row.id}>{types[row.type]}</Link>
            <p>{[row.customer, row.invoice, row.amountPaise && rupees(row.amountPaise)].filter(Boolean).join(" · ")}</p>
          </div>
          <div><span className="status-tag" data-tone={row.status === "failed" || row.status === "rejected" ? "rose" : "indigo"}>{statuses[row.status]}</span>
            {row.priority && row.status === "pending" && <p>High priority</p>}</div>
          <div><time dateTime={row.createdAt}>{approvalTime(row.createdAt)}</time><p>{row.assignee ?? "Unassigned"}</p></div>
        </li>)}</ul>
      </section>}
      {report.legacy.length > 0 && <section className={`surface ${styles.card} ${styles.stack}`}><h2>Existing reminder drafts</h2>
        <ul className={styles.rows}>{report.legacy.map((row) => <li key={row.id}>
          <div><strong>{types[row.type]}</strong><p>{row.customer} · {row.number}</p></div>
          <NewRequest endpoint={endpoint} resourceId={row.id} type={row.type} />
        </li>)}</ul>
      </section>}
      {!report.items.length && !report.legacy.length && <p>No approval requests match these filters.</p>}
      {(query.has("after") || report.nextCursor) && <nav className={styles.actions} aria-label="Approval request pages">
        {query.has("after") && <Link className="secondary" href={approvalPath + "?" + first}>First page</Link>}
        {report.nextCursor && <Link className="secondary" href={approvalPath + "?" + next}>Next page</Link>}
      </nav>}
    </> : <p role="alert">Approval requests could not be loaded.</p>}
  </section>;
}
