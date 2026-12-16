import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { backendQuery } from "../../auth-server";
import { workspaceAccess } from "../workspace-server";
import { OpenCase } from "./dispute-controls";
import { apiPath, caseRef, categories, path, priorities, rupees, stamp, statuses, uuid, type CaseRow, type List } from "./dispute-data";
import styles from "./disputes.module.css";

type InvoiceOption = { id: string; number: string; balancePaise: string; customerName?: string; status: string; hasActiveDispute: boolean };
type Metrics = { active: number; disputedPaise: string; highPriority: number; awaitingCustomer: number; resolved: number; averageResolutionHours: number | null };
const options = (values: Record<string, string>) => Object.entries(values).map(([key, name]) => <option key={key} value={key}>{name}</option>);

export default async function DisputesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ activeId, canManage }, search] = await Promise.all([workspaceAccess("invoices"), searchParams]);
  if (!activeId) return <section className={styles.page}><h1 className="workspace-title">Disputes</h1>
    <p>Select an organization to review payment disputes.</p></section>;
  const endpoint = apiPath(activeId);
  const prefix = "/api/v1/orgs/" + activeId;
  const after = typeof search.after === "string" && uuid.test(search.after) ? search.after : undefined;
  const selected = typeof search.invoice === "string" && uuid.test(search.invoice) ? search.invoice : undefined;
  const parseText = (value: unknown) => typeof value === "string" ? value.trim().slice(0, 100) : "";
  const filter = new URLSearchParams();
  for (const [key, allowed] of Object.entries({ status: { active: "active", all: "all", ...statuses }, category: categories, priority: priorities })) {
    const value = parseText(search[key]);
    if (Object.hasOwn(allowed, value)) filter.set(key, value);
  }
  const term = parseText(search.search);
  const invoiceSearch = parseText(search.invoiceSearch);
  if (term) filter.set("search", term);
  const urlFilter = new URLSearchParams(filter);
  if (after) filter.set("after", after);
  const [result, eligible, chosen] = await Promise.all([
    backendQuery(endpoint + "/dashboard?" + filter),
    canManage ? backendQuery(prefix + "/invoices?" + new URLSearchParams({ limit: "100", status: "issued", ...(invoiceSearch ? { q: invoiceSearch } : {}) })) : null,
    canManage && selected ? backendQuery(prefix + "/invoices/" + selected) : null,
  ]);
  if (result.status === 401) redirect("/sign-in");
  if (result.status === 403) notFound();
  if (!result.ok) throw new Error("The dispute dashboard could not be loaded");
  const report: List<CaseRow> & { metrics: Metrics } = await result.json();
  const selectable = (row: InvoiceOption) => row.status === "issued" && !row.hasActiveDispute && BigInt(row.balancePaise) > BigInt(0);
  const invoices: InvoiceOption[] = eligible?.ok ? ((await eligible.json()) as List<InvoiceOption>).items.filter(selectable) : [];
  const invoice = chosen?.ok ? await chosen.json() as InvoiceOption : null;
  if (invoice && selectable(invoice) && !invoices.some(({ id }) => invoice.id === id)) invoices.unshift(invoice);
  const { metrics } = report;
  const duration = metrics.averageResolutionHours === null ? "Unavailable" : metrics.averageResolutionHours < 48
    ? metrics.averageResolutionHours + " hr" : (metrics.averageResolutionHours / 24).toFixed(1) + " days";
  const counters = [
    ["Total active disputes", metrics.active], ["Total disputed amount", rupees(metrics.disputedPaise)],
    ["High-priority cases", metrics.highPriority], ["Awaiting customer response", metrics.awaitingCustomer],
    ["Resolved disputes", metrics.resolved], ["Average resolution duration", duration],
  ];
  const next = new URLSearchParams(urlFilter);
  if (report.nextCursor) next.set("after", report.nextCursor);
  return <section className={styles.page}>
    <header className={styles.header}><div><h1 className="workspace-title">Disputes</h1>
      <p className="workspace-subtitle">Track payment disputes, case evidence, and authorized resolutions.</p></div>
      {canManage && <Link className="primary" href="#new-case">New dispute</Link>}</header>
    <dl className={styles.metrics}>{counters.map(([label, value]) => <div className={`surface ${styles.card}`} key={label}>
      <dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    <section className={`surface ${styles.card} ${styles.stack}`}>
      <h2>Dispute register</h2>
      <form method="get" action={path} className={styles.fields}>
        <label className={styles.field}>Search cases<input name="search" placeholder="Reference, invoice, or customer" defaultValue={term} /></label>
        <label className={styles.field}>Status<select name="status" defaultValue={filter.get("status") ?? "active"}>{options({
          active: "All active", all: "All cases", ...statuses,
        })}</select></label>
        <label className={styles.field}>Category<select name="category" defaultValue={filter.get("category") ?? ""}>
          <option value="">All categories</option>{options(categories)}</select></label>
        <label className={styles.field}>Priority<select name="priority" defaultValue={filter.get("priority") ?? ""}>
          <option value="">All priorities</option>{options(priorities)}</select></label>
        <div><button className="secondary">Apply filters</button></div>
      </form>
      {!report.items.length && <p className="text-muted">No cases match these filters.</p>}
      <ul className={styles.rows}>{report.items.map((item) => <li className={styles.row} key={item.id}>
        <div><Link className={styles.link} href={path + "/" + item.id}>{caseRef(item.caseNumber)}</Link><p>{item.invoiceNumber} · {item.customer}</p></div>
        <div><strong>{categories[item.category]}</strong><p>{statuses[item.status]} · {item.assignedName ?? "Unassigned"}</p></div>
        <div><strong>{rupees(item.claimedPaise)}</strong><p>Updated {stamp(item.updatedAt)}</p></div>
        <span className={styles.badge} data-priority={item.priority}>{priorities[item.priority]}</span>
      </li>)}</ul>
      <div className={styles.actions}>{after && <Link className="secondary" href={path + "?" + urlFilter}>First page</Link>}
        {report.nextCursor && <Link className="secondary" href={path + "?" + next}>Older cases</Link>}</div>
    </section>
    {canManage && <section id="new-case" className={`surface ${styles.card} ${styles.stack}`}>
      <h2>Open a dispute</h2>
      <form method="get" action={path + "#new-case"} className={styles.fields}>
        <label className={styles.field}>Find an invoice<input name="invoiceSearch" defaultValue={invoiceSearch} maxLength={100} /></label>
        <div><button className="secondary">Find invoices</button></div>
      </form>
      {selected && (!invoice || !selectable(invoice)) && <p>The selected invoice has an active dispute or no outstanding balance.</p>}
      {invoices.length ? <OpenCase key={activeId + ":" + selected + ":" + invoiceSearch} endpoint={endpoint}
        invoices={invoices} selected={invoice && selectable(invoice) ? selected : undefined} />
        : <p>No eligible issued invoices match the invoice search.</p>}
    </section>}
  </section>;
}
