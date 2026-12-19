import { CalendarDays, Download, FileText } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { backendQuery } from "../auth-server";
import { displayDate } from "./invoices/receivables";
import { DashboardActivity, DashboardCharts, Empty, KpiCards, Panel } from "./overview/dashboard-components";
import { DashboardRefresh } from "./overview/dashboard-controls";
import { FinancialInsights } from "./overview/financial-insights";
import { queryFields, reportQuery, type OverviewReport, type Search } from "./overview/report";
import { workspaceAccess } from "./workspace-server";
import styles from "./dashboard.module.css";

export default function Workspace({ searchParams }: { searchParams: Promise<Search> }) {
  return <section className={styles.dashboard} aria-labelledby="overview-title">
    <header className={styles.heading}>
      <div>
        <h1 id="overview-title" className="workspace-title">Receivables Overview</h1>
        <p className="workspace-subtitle">Monitor collections, upcoming receipts, and payment risk.</p>
      </div>
      <Link href="/workspace/invoices" className="secondary"><FileText size={16} aria-hidden="true" />Open invoices</Link>
    </header>
    <Suspense fallback={<DashboardSkeleton />}><DashboardReport searchParams={searchParams} /></Suspense>
  </section>;
}

function DashboardSkeleton() {
  return <div role="status" className={styles.dashboard}>
    <span className="sr-only">Loading the financial overview…</span>
    <div className={styles.metrics} aria-hidden="true">{Array.from({ length: 8 }, (_, index) =>
      <div className={styles.skeleton} key={index} />)}</div>
  </div>;
}

async function DashboardReport({ searchParams }: { searchParams: Promise<Search> }) {
  const [{ activeId }, search] = await Promise.all([workspaceAccess(), searchParams]);
  if (!activeId) return <Empty>Select an organization to view its financial overview.</Empty>;
  const query = queryFields(search, ["from", "to"]);
  const response = await backendQuery(`/api/v1/orgs/${activeId}/analytics/overview?${query}`).catch(() => null);
  if (response?.status === 401) redirect("/sign-in");
  if (response?.status === 400) return <div className={styles.notice} role="alert">
    <p>Choose a date range of up to 366 days ending today or earlier.</p>
    <Link href="/workspace" className="secondary">Reset date range</Link>
  </div>;
  if (!response?.ok) return <div className={styles.notice} role="alert">
    <p>The financial overview is unavailable. Select an organization or try refreshing.</p><DashboardRefresh />
  </div>;
  const report: OverviewReport = await response.json();
  const { period, previousPeriod } = report;

  return <>
    <div className={styles.toolbar}>
      <form action="/workspace" method="get" className={styles.dateFilter} aria-label="Dashboard date range">
        <label>From<input type="date" name="from" key={`from-${period.from}`} defaultValue={period.from}
          max={new Date().toISOString().slice(0, 10)} required /></label>
        <label>To<input type="date" name="to" key={`to-${period.to}`} defaultValue={period.to}
          max={new Date().toISOString().slice(0, 10)} required /></label>
        <button type="submit" className="primary">Apply dates</button>
      </form>
      <div className={styles.toolbarActions}>
        <DashboardRefresh />
        <a href={`/workspace/overview/export?${reportQuery(period)}`} className="secondary" aria-describedby="overview-export-units"><Download size={16} aria-hidden="true" />Export CSV</a>
      </div>
      <p className={styles.periodCaption}>
        <CalendarDays size={15} aria-hidden="true" />
        Closing balances {displayDate(period.to)} · Compared with {displayDate(previousPeriod.from)} to {displayDate(previousPeriod.to)} · UTC
      </p>
      <p className={styles.periodCaption} id="overview-export-units">CSV amounts use paise (100 = ₹1) and rates use basis points (100 = 1%).</p>
    </div>
    <KpiCards report={report} />
    <DashboardCharts report={report} />
    <DashboardActivity report={report} />
    <Panel id="financial-insights" title="AI Financial Insights" subtitle="Suggestions for reviewing the selected period's receivables">
      <FinancialInsights key={`${activeId}:${period.from}:${period.to}`} organizationId={activeId}
        period={period} metrics={report.metrics} insights={report.insights} />
    </Panel>
  </>;
}
