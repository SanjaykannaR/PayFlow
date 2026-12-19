import Link from "next/link";
import { redirect } from "next/navigation";
import { backendQuery } from "../../auth-server";
import { displayDate, rupees } from "../invoices/receivables";
import { workspaceAccess } from "../workspace-server";
import { customerPath, directoryQuery, profileHref, riskLabel, riskTone, type DirectoryCustomer, type DirectoryQuery } from "./customer-data";
import { DirectoryActions } from "./customer-manager";
import styles from "./customers.module.css";

type Directory = { items: DirectoryCustomer[]; total: number; page: number; pageSize: number };

export default async function CustomersPage({ searchParams }: { searchParams: Promise<DirectoryQuery> }) {
  const [{ activeId, canManage }, search] = await Promise.all([workspaceAccess("customers"), searchParams]);
  if (!activeId) return <section className={styles.page}><h1 className="workspace-title">Customers</h1>
    <p className={styles.empty}>Select an organization to manage customers.</p></section>;
  const filters = directoryQuery(search);
  const result = await backendQuery(`/api/v1/orgs/${activeId}/customers/directory?${filters}`).catch(() => null);
  if (result?.status === 401) redirect("/sign-in");
  if (!result?.ok) return <section className={styles.page}><h1 className="workspace-title">Customers</h1>
    <p role="alert" className={styles.empty}>{result?.status === 400 ? "The directory filters are invalid." : "The customer directory is temporarily unavailable."}</p>
    <Link href={customerPath} className="secondary w-fit">Reload directory</Link></section>;
  const rows: Directory = await result.json();
  const exportQuery = new URLSearchParams(filters);
  exportQuery.delete("page");

  return <section className={styles.page}>
    <DirectoryActions key={activeId} organization={activeId} manager={canManage} exportQuery={exportQuery.toString()} />
    <form className={`surface ${styles.filters}`} action={customerPath} method="get" aria-label="Filter customers">
      <label className={styles.search}>Search<input name="q" type="search" maxLength={120} placeholder="Name, contact, email, or GSTIN" defaultValue={filters.get("q") ?? ""} /></label>
      <label>Status<select name="status" defaultValue={filters.get("status") ?? "active"}>
        <option value="active">Active</option><option value="archived">Archived</option><option value="all">All statuses</option>
      </select></label>
      <label>Invoice-based risk<select name="risk" defaultValue={filters.get("risk") ?? "all"}>
        <option value="all">All risk levels</option>{Object.entries(riskLabel).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>Sort by<select name="sort" defaultValue={filters.get("sort") ?? "name"}>
        <option value="name">Customer name</option><option value="outstanding">Outstanding balance</option>
        <option value="overdue">Overdue balance</option><option value="last-payment">Last payment</option>
      </select></label>
      <label>Order<select name="direction" defaultValue={filters.get("direction") ?? "asc"}>
        <option value="asc">Ascending</option><option value="desc">Descending</option>
      </select></label>
      <button className="primary" type="submit">Apply filters</button>
    </form>
    <div className={styles.heading}>
      <h2 className={styles.sectionTitle}>Customer directory</h2>
      <p className={styles.muted}>{rows.total} {rows.total === 1 ? "customer" : "customers"}</p>
    </div>
    {rows.items.length ? <DirectoryTable items={rows.items} /> : <p className={styles.empty}>No customers match these filters.</p>}
    <DirectoryPages filters={filters} total={rows.total} page={rows.page} pageSize={rows.pageSize} />
  </section>;
}

function DirectoryTable({ items }: { items: DirectoryCustomer[] }) {
  return <div className={`surface ${styles.tableWrap}`}>
    <table className={styles.directory} aria-label="Customer directory">
      <thead><tr>{["Customer", "Contact", "Billing", "Terms and credit", "Balances", "Invoice-based risk and status", "Last payment"].map((header) =>
        <th key={header} scope="col">{header}</th>)}</tr></thead>
      <tbody>{items.map((item) => <tr key={item.id}>
        <td data-label="Customer"><Link className={styles.textLink} href={profileHref(item.id)}>{item.name}</Link>
          <small>{item.companyName ?? "Company unspecified"}</small></td>
        <td data-label="Contact">{item.contactPerson ?? "—"}{item.email && <small>{item.email}</small>}{item.phone && <small>{item.phone}</small>}</td>
        <td data-label="Billing">{item.gstin ?? "—"}{item.billingAddress && <small className={styles.address}>{item.billingAddress}</small>}</td>
        <td data-label="Terms / credit">{item.paymentTermsDays === null ? "Terms unspecified" : `${item.paymentTermsDays} days`}
          <small>{item.creditLimitPaise === null ? "No credit limit" : rupees(item.creditLimitPaise)}</small></td>
        <td data-label="Balances"><strong>{rupees(item.outstandingPaise)}</strong><small>{rupees(item.overduePaise)} overdue</small></td>
        <td data-label="Invoice-based risk / status"><span className="status-tag" data-tone={riskTone[item.risk]}>{riskLabel[item.risk]}</span>
          <small>{item.status === "active" ? "Active" : "Archived"}</small></td>
        <td data-label="Last payment">{item.lastPaymentDate ? <time dateTime={item.lastPaymentDate}>
          {displayDate(item.lastPaymentDate)}</time> : "No payments"}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}

function DirectoryPages({ page, total, pageSize, filters }: { page: number; total: number; pageSize: number; filters: URLSearchParams }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages === 1 && page === 1) return null;
  function href(number: number) {
    const query = new URLSearchParams(filters);
    query.set("page", String(number));
    return `${customerPath}?${query}`;
  }
  return <nav className={styles.actions} aria-label="Customer pages">
    {page > 1 && <Link href={href(Math.min(pages, page - 1))} className="secondary">Previous page</Link>}
    <span className={styles.muted}>Page {page} of {pages}</span>
    {page < pages && <Link href={href(page + 1)} className="secondary">Next page</Link>}
  </nav>;
}
