import { ArrowUpRight, CalendarDays, CircleAlert, Clock3, Landmark, ShieldAlert } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { authQuery, backendQuery } from "../auth-server";
import { rupees } from "./invoices/receivables";
import styles from "./dashboard.module.css";

type Metric = { amountPaise: string; count: number };
type Snapshot = {
  asOf: string;
  totals: Record<"outstanding" | "overdue" | "disputed" | "dueSoon", Metric>;
  aging: { label: string; amountPaise: string; count: number; percent: number }[];
  attention: { id: string; number: string; customer: string; balancePaise: string; score: number;
    level: string; reasons: string[] }[];
  riskVersion: string;
  forecast: { version: string; disputedPaise: string; windows: { days: number; amountPaise: string }[] };
};

const metrics = [
  { key: "outstanding", title: "Outstanding", icon: Landmark },
  { key: "overdue", title: "Overdue", icon: CircleAlert },
  { key: "disputed", title: "Disputed", icon: ShieldAlert },
  { key: "dueSoon", title: "Due in 7 Days", icon: Clock3 },
] as const;
const dateFormat = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "UTC" });
const counts = new Intl.NumberFormat("en-IN");

function invoiceCount(count: number) {
  return `${counts.format(count)} ${count === 1 ? "invoice" : "invoices"}`;
}

export default async function Workspace() {
  const session = await authQuery("get-session");
  if (session.status === 401) redirect("/sign-in");
  if (!session.ok) throw new Error("Could not load your PayFlow session");
  const identity = await session.json();
  if (!identity) redirect("/sign-in");
  const orgId: string | null = identity.session.activeOrganizationId;
  const response = orgId ? await backendQuery(`/api/v1/orgs/${orgId}/analytics/receivables`) : null;
  if (response?.status === 401) redirect("/sign-in");
  const snapshot: Snapshot | null = response?.ok ? await response.json() : null;

  return (
    <section className={styles.dashboard}>
      <header className={styles.heading}>
        <div>
          <h1>Receivables Overview</h1>
          {snapshot && <p><CalendarDays size={15} aria-hidden="true" /> Balances as of <time dateTime={snapshot.asOf}>
            {dateFormat.format(new Date(`${snapshot.asOf}T00:00:00Z`))}
          </time></p>}
        </div>
        {snapshot && <Link className={styles.action} href="/workspace/invoices">Open Invoices <ArrowUpRight aria-hidden="true" size={17} /></Link>}
      </header>
      {snapshot ? <Overview snapshot={snapshot} /> : (
        <div className={styles.panel}>
          <p>{!response || response.status === 403
            ? "Select an organization to view its receivables."
            : "Receivables are unavailable. Reload the page to try again."}</p>
        </div>
      )}
    </section>
  );
}

function Overview({ snapshot }: { snapshot: Snapshot }) {
  const highestInflow = BigInt(snapshot.forecast.windows.at(-1)?.amountPaise ?? "0");
  return <>
    <dl className={styles.metrics}>
      {metrics.map(({ key, title, icon: Icon }) => <div className={styles.metric} data-tone={key} key={key}>
        <dt><span><Icon size={18} aria-hidden="true" /></span>{title}</dt>
        <dd className={styles.amount}>{rupees(snapshot.totals[key].amountPaise)}</dd>
        <dd className={styles.caption}>{invoiceCount(snapshot.totals[key].count)}</dd>
      </div>)}
    </dl>

    <div className={styles.analysis}>
      <section className={styles.panel} aria-labelledby="receivables-aging">
        <h2 id="receivables-aging">Receivables Aging</h2>
        <p className={styles.caption}>Open balance by days past due</p>
        <ul className={styles.aging}>
          {snapshot.aging.map((bucket) => <li key={bucket.label}>
            <div className={styles.bucketLabel}>
              <span>{bucket.label} <span className={styles.caption}>· {counts.format(bucket.count)}</span></span>
              <strong>{rupees(bucket.amountPaise)}</strong>
            </div>
            <div className={styles.track} aria-hidden="true">
              <span style={{ width: `${bucket.percent}%` }} />
            </div>
          </li>)}
        </ul>
      </section>
      <section className={styles.panel} aria-labelledby="expected-inflows">
        <h2 id="expected-inflows">Expected Inflows</h2>
        <p className={styles.caption}>Cumulative cash expected within each window</p>
        <dl className={styles.forecast}>
          {snapshot.forecast.windows.map((window) => {
            const height = highestInflow ? Number(BigInt(window.amountPaise) * BigInt(100) / highestInflow) : 0;
            return <div key={window.days}>
              <dt>{counts.format(window.days)} days</dt>
              <dd>
                <strong>{rupees(window.amountPaise)}</strong>
                <span className={styles.column} aria-hidden="true">
                  <span style={{ height: `${height}%` }} />
                </span>
              </dd>
            </div>;
          })}
        </dl>
        <p className={styles.dispute}>Excluded disputed balances <strong>{rupees(snapshot.forecast.disputedPaise)}</strong></p>
        <details className={styles.assumptions}>
          <summary>Forecast Assumptions</summary>
          <p>Assumes full collection on each due date and collection of overdue balances in 7 days. Uses today’s outstanding balances and excludes active disputes and expenses.</p>
          <p className={styles.caption}><span translate="no">{snapshot.forecast.version}</span></p>
        </details>
      </section>
    </div>

    <section className={styles.panel} aria-labelledby="invoice-attention">
      <h2 id="invoice-attention">Invoices Needing Attention</h2>
      {snapshot.attention.length ? <ul className={styles.queue}>
        {snapshot.attention.map((invoice) => <li key={invoice.id}>
          <div className={styles.invoice}>
            <Link href={`/workspace/invoices?invoice=${invoice.id}`} translate="no">{invoice.number}</Link>
            <span>{invoice.customer}</span>
          </div>
          <div>
            <strong className={styles.risk} data-level={invoice.level}>{invoice.level} risk · {invoice.score}/100</strong>
            <p className={styles.caption}>{invoice.reasons.join(" · ")}</p>
          </div>
          <strong className={styles.invoiceAmount}>{rupees(invoice.balancePaise)}</strong>
        </li>)}
      </ul> : <p className={styles.empty}>You have no overdue or disputed invoices.</p>}
      <p className={styles.caption}>Risk rules <span translate="no">{snapshot.riskVersion}</span></p>
    </section>
  </>;
}
