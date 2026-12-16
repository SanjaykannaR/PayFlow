import Link from "next/link";
import { redirect } from "next/navigation";
import { backendQuery } from "../../auth-server";
import { displayDate, rupees, type Page } from "../invoices/receivables";
import { workspaceAccess } from "../workspace-server";
import { PaymentForms } from "./payment-forms";
import { paymentFilters, paymentMethods, paymentPath, paymentStatuses, type PaymentDashboard, type PaymentRow, type Search } from "./payment-data";
import styles from "./payments.module.css";

const labels = ["Payment ID", "Customer", "Invoice reference", "Payment date", "Amount", "Payment method",
  "Transaction reference", "Allocation status", "Recorded by"];
const monthFormat = new Intl.DateTimeFormat("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });

function Breakdown({ title, rows }: { title: string; rows: { label: string; amount: string }[] }) {
  const magnitude = (value: string) => { const number = BigInt(value); return number < BigInt(0) ? -number : number; };
  const maximum = rows.reduce((max, row) => magnitude(row.amount) > max ? magnitude(row.amount) : max, BigInt(1));
  return <section className={`surface ${styles.card}`}><h2>{title}</h2>
    {rows.length ? <ul className={styles.chart}>{rows.map(({ label, amount }) => <li key={label}>
      <span>{label}</span><meter aria-label={label + " amount relative to peak"} min={0} max={100}
        value={Number(magnitude(amount) * BigInt(100) / maximum)} /><strong>{rupees(amount)}</strong>
    </li>)}</ul> : <p className="text-muted">No payments recorded.</p>}
  </section>;
}

function Dashboard({ data }: { data: PaymentDashboard }) {
  return <>
    <div className={styles.kpis}>{[
      ["Total payments received", rupees(data.totalPaise)], ["Received this month", rupees(data.thisMonthPaise)],
      ["Unallocated payments", rupees(data.unallocatedPaise)], ["Partially paid invoices", data.partialInvoices.toLocaleString("en-IN")],
    ].map(([label, value]) => <section className={`surface ${styles.card}`} key={label}>
      <h2>{label}</h2><strong className={styles.metric}>{value}</strong>
    </section>)}</div>
    <div className={styles.panels}>
      <Breakdown title="Payment method distribution" rows={data.methods.map((row) => ({
        label: paymentMethods[row.method], amount: row.amountPaise }))} />
      <Breakdown title="Monthly collection trends" rows={data.months.map((row) => ({
        label: monthFormat.format(new Date(row.month + "-01T00:00:00Z")), amount: row.amountPaise }))} />
    </div>
  </>;
}

export default async function PaymentsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const [{ activeId, canManage }, search] = await Promise.all([workspaceAccess("payments"), searchParams]);
  if (!activeId) return <section><h1 className="workspace-title">Payments</h1><p>Select an organization to view payments.</p></section>;
  const prefix = "/api/v1/orgs/" + activeId + "/payments";
  const filters = paymentFilters(search);
  const [dashboard, directory] = await Promise.all([backendQuery(prefix + "/dashboard"), backendQuery(prefix + "?" + filters)]);
  if (dashboard.status === 401 || directory.status === 401) redirect("/sign-in");
  const summary: PaymentDashboard | null = dashboard.ok ? await dashboard.json() : null;
  const rows: Page<PaymentRow> | null = directory.ok ? await directory.json() : null;
  const exportFilters = new URLSearchParams(filters);
  exportFilters.delete("after");
  const next = new URLSearchParams(filters);
  if (rows?.nextCursor) next.set("after", rows.nextCursor);

  return <section className={styles.page}>
    <div className={styles.heading}><h1 className="workspace-title">Payments</h1>
      <a className="secondary" href={prefix + "/export?" + exportFilters}>Export CSV</a></div>
    {summary ? <Dashboard data={summary} /> : <p role="alert">Payment totals are temporarily unavailable.</p>}
    {canManage && <PaymentForms key={activeId} prefix={prefix} today={new Date().toISOString().slice(0, 10)} />}
    <h2 className={styles.sectionTitle}>Payment directory</h2>
    <form className={`surface ${styles.card} ${styles.fields}`} action={paymentPath} aria-label="Filter payments">
      <label>Search<input type="search" name="q" maxLength={160} defaultValue={filters.get("q") ?? ""} placeholder="Payment, customer, invoice or reference" /></label>
      <label>Method<select name="method" defaultValue={filters.get("method") ?? ""}><option value="">All methods</option>
        {Object.entries(paymentMethods).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      <label>Allocation status<select name="status" defaultValue={filters.get("status") ?? ""}><option value="">All statuses</option>
        {Object.entries(paymentStatuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      <label>From<input type="date" name="from" defaultValue={filters.get("from") ?? ""} /></label>
      <label>To<input type="date" name="to" defaultValue={filters.get("to") ?? ""} /></label>
      <label>Sort by<select name="sort" defaultValue={filters.get("sort") ?? "newest"}>
        <option value="newest">Newest first</option><option value="oldest">Oldest first</option>
        <option value="amount_desc">Highest amount</option><option value="amount_asc">Lowest amount</option>
      </select></label>
      {["customerId", "invoiceId"].map((key) => filters.has(key) && <input key={key} type="hidden" name={key} value={filters.get(key) ?? ""} />)}
      <button className="primary" type="submit">Apply filters</button><Link className="secondary" href={paymentPath}>Clear filters</Link>
    </form>
    {!rows ? <p role="alert">{directory.status === 400 ? "Check the payment directory filters." : "The payment directory is temporarily unavailable."}</p>
      : rows.items.length ? <div className={`surface ${styles.tableWrap}`}><table className={styles.table} aria-label="Payment directory">
        <thead><tr>{labels.map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{rows.items.map((row) => <tr key={row.id}>{[
          <Link key={row.id} href={paymentPath + "/" + row.id}>{row.id}</Link>, row.customer,
          row.invoiceReferences.join(", ") || "—", displayDate(row.receivedOn), rupees(row.amountPaise), paymentMethods[row.method],
          row.transactionReference ?? "—", paymentStatuses[row.status], row.recordedBy ?? row.recordedById ?? "—",
        ].map((value, index) => <td key={labels[index]} data-label={labels[index]}><span>{value}</span></td>)}</tr>)}</tbody>
      </table></div> : <p className={`surface ${styles.empty}`}>No payments match these filters.</p>}
    <nav aria-label="Payment pages" className={styles.actions}>
      {filters.has("after") && <Link className="secondary" href={paymentPath + "?" + exportFilters}>First page</Link>}
      {rows?.nextCursor && <Link className="secondary" href={paymentPath + "?" + next}>Next page</Link>}
    </nav>
  </section>;
}
