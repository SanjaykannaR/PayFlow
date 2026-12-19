import { ArrowUpRight, BarChart3, CalendarDays, ChartNoAxesCombined, CircleAlert, Clock3,
  Gauge, HandCoins, Landmark, Scale, ShieldAlert, Wallet } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { displayDate, rupees } from "../invoices/receivables";
import styles from "../dashboard.module.css";
import { detailHref, monthFormat, numberFormat, type Kpis, type OverviewReport, type Period, type ReportRow } from "./report";

const definitions = [
  { key: "outstanding", label: "Total outstanding", icon: Landmark, view: "outstanding", unit: "money",
    description: "Unpaid balances on issued invoices at the close." },
  { key: "overdue", label: "Total overdue", icon: CircleAlert, view: "overdue", unit: "money",
    description: "Outstanding balances due before the closing date." },
  { key: "collected", label: "Total collected", icon: Wallet, view: "collected", unit: "money",
    description: "Receipts less payment reversals recorded during the range." },
  { key: "disputed", label: "Disputed amount", icon: Scale, view: "disputed", unit: "money",
    description: "Outstanding balances with an active dispute. These balances can also be overdue." },
  { key: "dueSoon", label: "Due within 7 days", icon: CalendarDays, view: "due-soon", unit: "money",
    description: "Outstanding balances due from the closing date through seven days later." },
  { key: "highRisk", label: "High-risk customers", icon: ShieldAlert, view: "high-risk", unit: "count",
    description: "Distinct customers with at least one open invoice scoring 60 or above under the invoice-based indicator." },
  { key: "efficiencyBps", label: "Collection efficiency", icon: Gauge, view: "efficiency", unit: "percent",
    description: "Share of issued value collected by the close for invoices due during the range." },
  { key: "paymentDaysHundredths", label: "Average days to payment", icon: Clock3, view: "payment-days", unit: "days",
    description: "Average time from issuance to final receipt for invoices fully paid during the range." },
] as const;
type Unit = typeof definitions[number]["unit"];

function metricValue(metrics: Kpis, key: keyof Kpis) {
  const value = metrics[key];
  return typeof value === "object" && value !== null ? value.amountPaise : value;
}

function formatMetric(value: string | number, unit: Unit, difference = false) {
  if (unit === "money") return rupees(String(value));
  if (unit === "count") return numberFormat.format(Number(value));
  const amount = numberFormat.format(Number(value) / 100);
  return unit === "percent" ? `${amount}${difference ? " pp" : "%"}` : `${amount} days`;
}

function comparison(current: string | number | null, previous: string | number | null, unit: Unit) {
  if (current === null || previous === null) return "Comparison unavailable";
  const change = BigInt(current) - BigInt(previous);
  if (!change) return "No change vs prior period";
  return `${change > BigInt(0) ? "+" : "−"}${formatMetric(String(change > BigInt(0) ? change : -change), unit, true)} vs prior`;
}

export function KpiCards({ report }: { report: OverviewReport }) {
  return <>
    <div className={styles.metrics}>
      {definitions.map(({ key, label, icon: Icon, view, unit }) => {
        const current = metricValue(report.metrics, key);
        const previous = metricValue(report.previousMetrics, key);
        return <Link key={key} href={detailHref(report.period, view)} data-tone={key} className={styles.metric}
          aria-labelledby={`kpi-${key}-label`} aria-describedby={`kpi-${key}-value kpi-${key}-comparison`}>
          <span className={styles.metricLabel}><span className={styles.metricIcon}><Icon aria-hidden="true" size={17} /></span>
            <span id={`kpi-${key}-label`}>{label}</span><ArrowUpRight className={styles.metricArrow} aria-hidden="true" size={15} /></span>
          <strong id={`kpi-${key}-value`} className={styles.amount}>{current === null
            ? <><span aria-hidden="true">—</span><span className="sr-only">Unavailable</span></> : formatMetric(current, unit)}</strong>
          <span id={`kpi-${key}-comparison`} className={styles.caption}>{comparison(current, previous, unit)}</span>
        </Link>;
      })}
    </div>
    <details className={styles.definitions}>
      <summary>How KPIs are calculated</summary>
      <dl>{definitions.map(({ key, label, description, unit }) => {
        const previous = metricValue(report.previousMetrics, key);
        return <div key={key}><dt>{label}</dt><dd>{description}</dd>
          <dd className={styles.caption}>Prior period {previous === null ? "unavailable" : formatMetric(previous, unit)}</dd></div>;
      })}</dl>
    </details>
  </>;
}

export function Panel({ id, title, subtitle, action, children }: {
  id: string; title: string; subtitle?: string; action?: ReactNode; children: ReactNode;
}) {
  return <section id={id} className={styles.panel} aria-labelledby={`${id}-title`}>
    <header className={styles.panelHeading}>
      <div><h2 id={`${id}-title`}>{title}</h2>{subtitle && <p className={styles.caption}>{subtitle}</p>}</div>
      {action}
    </header>
    {children}
  </section>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className={styles.empty}>{children}</p>;
}

const scale = (value: string, max: bigint) => max ? Number(BigInt(value) * BigInt(10_000) / max) / 100 : 0;
const largest = (amounts: string[]) => amounts.reduce((max, amount) => BigInt(amount) > max ? BigInt(amount) : max, BigInt(0));
const magnitude = (amount: string) => amount.startsWith("-") ? amount.slice(1) : amount;

export function DashboardCharts({ report }: { report: OverviewReport }) {
  const { period, forecast, aging, trends, risk } = report;
  const forecastMax = largest(forecast.windows.map((point) => point.amountPaise));
  const trendMax = largest(trends.flatMap(({ issuedPaise, collectedPaise }) => [issuedPaise, magnitude(collectedPaise)]));
  const riskTotal = risk.reduce((sum, item) => sum + item.count, 0);
  return <>
    <div className={styles.split}>
      <Panel id="monthly-trends" title="Monthly Invoice and Collection Trends" subtitle="Issued value and receipts within the selected dates"
        action={<BarChart3 aria-hidden="true" className={styles.panelIcon} size={19} />}>
        {trendMax ? <div className={styles.trends}>
          <div className={styles.legend}><span data-series="issued">Invoiced</span><span data-series="received">Collected</span></div>
          <ul className={styles.trendList}>{trends.map(({ month, issuedPaise, collectedPaise }) => (
            <li key={month}><span className={styles.month}>{monthFormat.format(new Date(`${month}-01T00:00:00Z`))}</span>
              <div>{([["issued", "Invoiced", issuedPaise], ["received", "Collected", collectedPaise]] as const).map(([key, label, amount]) =>
                <Link href={detailHref(period, `${key}:${month}`)} key={key} className={styles.trendBar} data-series={key}
                  aria-label={`${label} ${monthFormat.format(new Date(`${month}-01T00:00:00Z`))}, ${rupees(amount)}`}>
                  <span className={styles.track} aria-hidden="true"><span style={{ width: `${scale(magnitude(amount), trendMax)}%` }} /></span>
                  <strong>{rupees(amount)}</strong>
                </Link>)}</div>
            </li>
          ))}</ul>
        </div> : <Empty>No invoices were issued or payments received in this period.</Empty>}
      </Panel>
      <Panel id="receivables-aging" title="Receivables Aging" subtitle="Open balances grouped by days past due">
        {report.metrics.outstanding.count ? <ul className={styles.distribution}>{aging.map(({ label, percent, count, amountPaise }, index) =>
          <li key={label}><Link href={detailHref(period, `aging:${index}`)}>
            <span>{label} <small>{count} {count === 1 ? "invoice" : "invoices"}</small></span><strong>{rupees(amountPaise)}</strong>
            <span className={styles.track} aria-hidden="true"><span style={{ width: `${percent}%` }} /></span>
          </Link></li>)}</ul> : <Empty>No open balances at the end of this period.</Empty>}
      </Panel>
    </div>
    <div className={styles.split}>
      <Panel id="expected-inflows" title="Expected Inflows" subtitle="Cumulative undisputed receipts from the closing date"
        action={<ChartNoAxesCombined aria-hidden="true" className={styles.panelIcon} size={19} />}>
        {forecastMax ? <ul className={styles.forecast}>{forecast.windows.map(({ days, amountPaise }) => <li key={days}>
          <Link href={detailHref(period, `forecast:${days}`)}>
            <div className={styles.column} aria-hidden="true"><span style={{ height: `${scale(amountPaise, forecastMax)}%` }} /></div>
            <strong>{rupees(amountPaise)}</strong><span>{days} days</span>
          </Link>
        </li>)}</ul> : <Empty>No undisputed receipts are forecast within 90 days.</Empty>}
        <details className={styles.assumptions}><summary>Forecast Assumptions</summary>
          <p>Projects payment at the due date or after seven days for overdue invoices. Excludes {rupees(forecast.disputedPaise)} in disputed balances.</p>
        </details>
      </Panel>
      <Panel id="risk-distribution" title="Customer Risk Distribution" subtitle="Invoice-based indicator grouped by each customer’s highest open-invoice score">
        {riskTotal ? <ul className={styles.distribution}>{risk.map(({ level, count }) =>
          <li key={level} data-level={level}><Link href={detailHref(period, `risk:${level}`)}>
            <span>{level} risk</span><strong>{count} {count === 1 ? "customer" : "customers"}</strong>
            <span className={styles.track} aria-hidden="true"><span style={{ width: `${count * 100 / riskTotal}%` }} /></span>
          </Link></li>)}</ul> : <Empty>No customers with open receivables at the close.</Empty>}
      </Panel>
    </div>
    <Panel id="cash-projection" title="Cash Flow Projection" subtitle="Actual collections and projected gross receivables"
      action={<HandCoins aria-hidden="true" className={styles.panelIcon} size={19} />}>
      <div className={styles.projection}>
        <Link href={detailHref(period, "collected")}><span>Collected in this period</span><strong>{rupees(report.metrics.collected)}</strong></Link>
        <Link href={detailHref(period, "forecast:90")}><span>Projected gross inflow over 90 days</span><strong>{rupees(forecast.windows.at(-1)?.amountPaise ?? "0")}</strong></Link>
        <Link href="/workspace/cash-flow?days=90"><span>Net cash projection</span><strong>Open Cash Flow</strong>
          <p className={styles.caption}>The 90-day forecast uses confirmed cash balances and expenses. The Action Center cash plan covers seven days.</p>
        </Link>
      </div>
    </Panel>
  </>;
}

export function InvoiceRows({ rows, empty, dateLabel = "Date", amountLabel = "Amount" }: {
  rows: ReportRow[]; empty: string; dateLabel?: string; amountLabel?: string;
}) {
  if (!rows.length) return <Empty>{empty}</Empty>;
  return <div className={styles.tableWrap}><table className={styles.table}>
    <thead><tr><th scope="col">Record</th><th scope="col">{dateLabel}</th><th scope="col">{amountLabel}</th></tr></thead>
    <tbody>{rows.map(({ id, invoiceId, label, customer, date, amountPaise, note, paidPaise, paymentDays, type }) =>
      <tr key={`${type ?? "record"}-${id}`}>
        <td>{invoiceId ? <Link href={`/workspace/invoices?invoice=${invoiceId}`}>{label}</Link> : <strong>{label}</strong>}
          {type === "invoice" && <small>Invoice issued</small>}
          {customer && <small>{customer}</small>}{note && <small>{note}</small>}
          {paymentDays !== undefined && <small>{paymentDays} {paymentDays === 1 ? "day" : "days"} to payment</small>}
        </td>
        <td><time dateTime={date}>{displayDate(date)}</time></td>
        <td>{rupees(amountPaise)}{paidPaise !== undefined && <small>{rupees(paidPaise)} collected</small>}</td>
      </tr>)}</tbody>
  </table></div>;
}

export function DashboardActivity({ report }: { report: OverviewReport }) {
  const { period, operations } = report;
  const status = { drafted: "Draft saved", running: "Running", failed: "Failed" };
  return <>
    <div className={styles.split}>
      <Panel id="overdue-customers" title="Top Overdue Customers" subtitle="Customers ranked by their unpaid overdue balances">
        {report.overdueCustomers.length ? <ul className={styles.records}>{report.overdueCustomers.map((customer) =>
          <li key={customer.id}><Link href={detailHref(period, `customer:${customer.id}`)}>{customer.customer}</Link>
            <small>{customer.count} {customer.count === 1 ? "invoice" : "invoices"}</small><strong>{rupees(customer.amountPaise)}</strong>
          </li>)}</ul> : <Empty>No customers have overdue balances at the close.</Empty>}
      </Panel>
      <Panel id="upcoming-payments" title="Upcoming Payment Deadlines" subtitle="Open invoices due in the seven days from the close">
        <InvoiceRows rows={report.deadlines} empty="No payments are due in this window." dateLabel="Due date" amountLabel="Balance" />
      </Panel>
    </div>
    <div className={styles.split}>
      <Panel id="invoice-attention" title="Priority Action Center" subtitle="Invoices ordered by risk score and balance"
        action={<Link href="/workspace/action-center" className="secondary">Action Center</Link>}>
        {!!operations?.pendingApprovals && <p className={styles.priorityNotice}>
          <Link href="#pending-approvals">{operations.pendingApprovals === 1
            ? "Review one pending reminder approval" : `Review ${operations.pendingApprovals} pending reminder approvals`}</Link>
        </p>}
        <InvoiceRows rows={report.attention.map((item) => ({
          id: item.id, invoiceId: item.id, label: item.number, customer: item.customer,
          date: item.dueDate, amountPaise: item.balancePaise, note: `${item.level} risk (${item.score}/100) · ${item.reasons.join(" · ")}`,
        }))} empty="No overdue or disputed invoices to review at the close." dateLabel="Due date" amountLabel="Balance" />
      </Panel>
      <Panel id="recent-transactions" title="Recent Financial Transactions" subtitle="Latest invoice issuances and payments in the selected range">
        <InvoiceRows rows={report.transactions} empty="No financial transactions in this period." />
      </Panel>
    </div>
    <div className={styles.split}>
      <Panel id="ai-activity" title="AI Collection Activity" subtitle="Latest collection runs started in the selected period">
        {!operations ? <Empty>Collection runs are visible to organization owners and admins.</Empty>
          : operations.runs.length ? <ul className={styles.records}>{operations.runs.map((run) =>
            <li key={run.id}><Link href={`/workspace/invoices?invoice=${run.invoiceId}`}>{run.number}</Link>
              <small>{displayDate(run.date.slice(0, 10))}</small><span className="status-tag">{status[run.status]}</span></li>)}</ul>
            : <Empty>No AI collection runs in this period.</Empty>}
      </Panel>
      <Panel id="pending-approvals" title="Pending Approvals" subtitle="Live queue for the selected organization"
        action={operations ? <Link href="/workspace/approvals" className="secondary">Approvals</Link> : null}>
        {!operations ? <Empty>Reminder approvals are visible to organization owners and admins.</Empty>
          : operations.pendingApprovals ? <>
            <p className={styles.caption}>{operations.pendingApprovals} {operations.pendingApprovals === 1 ? "draft awaits" : "drafts await"} review.</p>
            <ul className={styles.records}>{operations.approvals.map((draft) => <li key={draft.id}>
              <Link href={`/workspace/invoices?invoice=${draft.invoiceId}`}>{draft.number}</Link>
              <small>{displayDate(draft.date.slice(0, 10))}</small><span className="status-tag" data-tone="amber">Needs review</span>
            </li>)}</ul>
          </> : <Empty>No eligible reminder drafts are awaiting approval.</Empty>}
      </Panel>
    </div>
  </>;
}
