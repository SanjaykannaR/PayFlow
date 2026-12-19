import Link from "next/link";
import { redirect } from "next/navigation";
import { backendQuery } from "../../auth-server";
import { displayDate, rupees, type Page } from "../invoices/receivables";
import { workspaceAccess } from "../workspace-server";
import { labels, riskPath, riskTime, type Category, type Dashboard, type Summary } from "./risk-data";
import { ThresholdForm } from "./risk-controls";
import styles from "./risk.module.css";

const categoryOrder: Category[] = ["high", "medium", "low", "insufficient", "pending"];

function Charts({ report }: { report: Dashboard }) {
  const distribution = categoryOrder.map((category) => report.distribution.find((row) => row.category === category)
    ?? { category, count: 0, outstandingPaise: "0" });
  const count = (category: Category) => distribution.find((row) => row.category === category)?.count ?? 0;
  const total = distribution.reduce((sum, row) => sum + row.count, 0);
  const trendOrder = ["high", "medium", "low", "insufficient"] as const;
  const peak = Math.max(1, ...report.trends.map((row) => trendOrder.reduce((sum, key) => sum + row[key], 0)));
  return <>
    <dl className={styles.grid}>{[["Total assessed customers", report.assessedCustomers], ["High-risk customers", count("high")],
      ["Medium-risk customers", count("medium")], ["Low-risk customers", count("low")]].map(([label, value]) =>
      <div key={label} className={`surface ${styles.card}`}><dt>{label}</dt><dd className={styles.value}>{value}</dd></div>)}</dl>
    <div className={styles.panels}>
      <section className={`surface ${styles.card} ${styles.stack}`}><h2>Risk distribution</h2>
        <ul className={styles.distribution}>{distribution.map((row) => <li key={row.category}>
          <Link className={styles.link} href={riskPath + "?category=" + row.category}>{labels[row.category]}</Link>
          <div className={styles.chartTrack} aria-hidden="true"><span className={styles.segment} data-category={row.category}
            style={{ width: (total ? row.count * 100 / total : 0) + "%" }} /></div>
          <span>{row.count} · {rupees(row.outstandingPaise)}</span>
        </li>)}</ul>
      </section>
      <section className={`surface ${styles.card} ${styles.stack}`}><h2>Customer risk trends</h2>
        <p className="text-muted">Weekly view of the latest assessment available on each date.</p>
        <ul className={styles.stack}>{report.trends.map((row) => {
          const counts = trendOrder.reduce((sum, key) => sum + row[key], 0);
          const summary = trendOrder.map((key) => labels[key] + " " + row[key]).join(", ");
          return <li key={row.date} className={styles.chartRow} aria-label={displayDate(row.date) + " · " + summary}>
            <time dateTime={row.date}>{displayDate(row.date)}</time>
            <div className={styles.chartTrack} aria-hidden="true">{trendOrder.map((key) => <span key={key} data-category={key}
              className={styles.segment} style={{ width: row[key] * 100 / peak + "%" }} title={labels[key] + ": " + row[key]} />)}</div>
            <span>{counts}</span>
          </li>;
        })}</ul>
        <ul className={styles.actions}>{trendOrder.map((key) => <li className={styles.tag} data-category={key} key={key}>{labels[key]}</li>)}</ul>
      </section>
    </div>
  </>;
}

export default async function RiskPage({ searchParams }: { searchParams: Promise<{ category?: string; q?: string; after?: string }> }) {
  const [{ activeId, canManage }, search] = await Promise.all([workspaceAccess("settings"), searchParams]);
  if (!activeId) return <section><h1 className="workspace-title">Risk Intelligence</h1><p>Select an organization to view risk assessments.</p></section>;
  const prefix = "/api/v1/orgs/" + activeId + "/risk";
  const filters = new URLSearchParams();
  for (const key of ["category", "q", "after"] as const) if (typeof search[key] === "string" && search[key].trim()) filters.set(key, search[key].trim());
  const [summary, directory] = await Promise.all([backendQuery(prefix + "/dashboard"), backendQuery(prefix + "/customers?" + filters)]);
  if (summary.status === 401 || directory.status === 401) redirect("/sign-in");
  const report: Dashboard | null = summary.ok ? await summary.json() : null;
  const rows: Page<Summary> | null = directory.ok ? await directory.json() : null;
  const first = new URLSearchParams(filters);
  first.delete("after");
  const next = new URLSearchParams(first);
  if (rows?.nextCursor) next.set("after", rows.nextCursor);

  return <section className={styles.page}>
    <h1 className="workspace-title">Risk Intelligence</h1>
    <p className="text-muted">Heuristic scores guide collection priority. Customers without cash settlement history show a possible range.</p>
    <p className="text-muted">These figures use saved portfolio assessments. The invoice-based indicators in Overview, Customers, and Invoices can be available while a portfolio assessment is pending.</p>
    {report ? <>
      <Charts report={report} />
      {canManage && <ThresholdForm key={activeId} prefix={prefix} current={report.thresholds} />}
      <div className={styles.panels}>
        <section className={`surface ${styles.card} ${styles.stack}`}><h2>Highest-risk invoices</h2>
          {report.invoices.length ? <ul className={styles.list}>{report.invoices.map((invoice) => <li key={invoice.id}>
            <div className={styles.heading}>
              <Link className={styles.link} href={"/workspace/invoices?invoice=" + invoice.id}>{invoice.number}</Link>
              <span className={styles.tag} data-category={invoice.category}>{invoice.score}/100 · {labels[invoice.category]}</span>
            </div>
            <p><Link className={styles.link} href={riskPath + "/" + invoice.customerId + "?invoice=" + invoice.id}>{invoice.customer}</Link>
              {" · "}{rupees(invoice.outstandingPaise)}{" · "}{invoice.daysOverdue ? invoice.daysOverdue + " days overdue" : "Current"}</p>
          </li>)}</ul> : <p>No open invoices have a numeric assessment.</p>}
        </section>
        <section className={`surface ${styles.card} ${styles.stack}`}><h2>Recent risk changes</h2>
          {report.changes.length ? <ul className={styles.list}>{report.changes.map((change) => <li key={change.id}>
            <div className={styles.heading}><Link className={styles.link} href={riskPath + "/" + change.customerId}>{change.customer}</Link>
              <time dateTime={change.calculatedAt}>{riskTime(change.calculatedAt)}</time></div>
            <p>{labels[change.fromCategory]} {change.fromScore ?? ""} → <strong>{labels[change.category]} {change.score ?? ""}</strong></p>
          </li>)}</ul> : <p>No score or category changes in the last 30 days.</p>}
        </section>
      </div>
    </> : <p role="alert">The risk dashboard is temporarily unavailable.</p>}
    <h2 className={styles.headline}>Customer risk directory</h2>
    <form method="get" action={riskPath} className={`surface ${styles.card} ${styles.fields}`}>
      <label>Search customers<input type="search" name="q" maxLength={160} defaultValue={filters.get("q") ?? ""} /></label>
      <label>Risk category<select name="category" defaultValue={filters.get("category") ?? ""}><option value="">All categories</option>
        {categoryOrder.map((category) => <option key={category} value={category}>{labels[category]}</option>)}</select></label>
      <button className="primary">Apply filters</button>
    </form>
    {rows?.items.length ? <div className={`surface ${styles.tableWrap}`}><table className={styles.table}>
      <thead><tr>{["Customer", "Category", "Score", "Outstanding", "Last assessed"].map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
      <tbody>{rows.items.map((row) => <tr key={row.id}>
        <td><Link className={styles.link} href={riskPath + "/" + row.id}>{row.name}</Link></td>
        <td className={styles.tag} data-category={row.category}>{labels[row.category]}</td><td>{row.score ?? "—"}</td>
        <td>{rupees(row.outstandingPaise)}</td><td>{row.calculatedAt ? riskTime(row.calculatedAt) : "—"}</td>
      </tr>)}</tbody>
    </table></div> : <p role={rows ? undefined : "alert"}>{rows ? "No customers match these filters." : "The risk directory could not be loaded."}</p>}
    <nav className={styles.actions} aria-label="Risk directory pagination">
      {filters.has("after") && <Link className="secondary" href={riskPath + "?" + first}>First page</Link>}
      {rows?.nextCursor && <Link className="secondary" href={riskPath + "?" + next}>Next page</Link>}
    </nav>
  </section>;
}
