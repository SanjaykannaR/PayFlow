import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { redirect } from "next/navigation";
import { backendQuery } from "../../../auth-server";
import { displayDate } from "../../invoices/receivables";
import { workspaceAccess } from "../../workspace-server";
import styles from "../../dashboard.module.css";
import { Empty, InvoiceRows } from "../dashboard-components";
import { detailHref, monthFormat, queryFields, reportQuery, type Period, type ReportRow, type Search } from "../report";

const labels: Record<string, string> = {
  outstanding: "Outstanding receivables", overdue: "Overdue invoices", collected: "Payments received",
  disputed: "Disputed balances", "due-soon": "Payments due within seven days", "high-risk": "High-risk customers",
  efficiency: "Invoices in the collection efficiency cohort", "payment-days": "Invoices settled during the period",
};
const aging = ["Current", "1–30 days past due", "31–60 days past due", "61–90 days past due", "91+ days past due"];

function viewLabel(view: string) {
  const [kind, value] = view.split(":");
  switch (kind) {
    case "aging": return aging[Number(value)];
    case "forecast": return `Projected gross inflows within ${value} days`;
    case "risk": return `${value}-risk customers`;
    case "issued":
    case "received": return `${kind === "issued" ? "Invoices issued" : "Payments received"} · ${monthFormat.format(new Date(`${value}-01T00:00:00Z`))}`;
    case "customer": return "Overdue invoices for this customer";
    default: return labels[kind];
  }
}

export default async function OverviewDetails({ searchParams }: { searchParams: Promise<Search> }) {
  const [{ activeId }, search] = await Promise.all([workspaceAccess(), searchParams]);
  const query = queryFields(search, ["from", "to", "view", "page"]);
  const view = query.get("view");
  if (!activeId || !view) redirect("/workspace");
  const response = await backendQuery(`/api/v1/orgs/${activeId}/analytics/overview/details?${query}`).catch(() => null);
  if (response?.status === 401) redirect("/sign-in");
  if (!response?.ok) return <section className={styles.dashboard}>
    <h1 className="workspace-title">Report details</h1>
    <Empty>{response?.status === 400 ? "Choose a valid dashboard filter." : "Report details are temporarily unavailable."}</Empty>
    <Link className="secondary w-fit" href="/workspace">Back to Overview</Link>
  </section>;
  const { period, page, pageSize, total, items }: {
    period: Period; page: number; pageSize: number; total: number; items: ReportRow[];
  } = await response.json();
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return <section className={styles.dashboard}>
    <Link className="secondary w-fit" href={`/workspace?${reportQuery(period)}`}><ArrowLeft size={16} aria-hidden="true" />Back to Overview</Link>
    <header><h1 className="workspace-title">{viewLabel(view)}</h1>
      <p className="workspace-subtitle">{displayDate(period.from)} to {displayDate(period.to)} · {total} {total === 1 ? "record" : "records"}</p>
    </header>
    <div className={styles.panel}><InvoiceRows rows={items} empty="No records match this filter." /></div>
    {(pages > 1 || page > 1) && <nav className={styles.pagination} aria-label="Report pages">
      {page > 1 && <Link className="secondary" href={detailHref(period, view, Math.min(pages, page - 1))}>Previous</Link>}
      <span>Page {page} of {pages}</span>
      {page < pages && <Link className="secondary" href={detailHref(period, view, page + 1)}>Next</Link>}
    </nav>}
  </section>;
}
