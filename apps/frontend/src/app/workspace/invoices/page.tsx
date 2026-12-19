import Link from "next/link";
import { allows } from "@payflow/db/permissions";
import { ArrowLeft, ChevronRight, FileText, Plus, X } from "lucide-react";
import { notFound, redirect } from "next/navigation";
import { authQuery, backendQuery } from "../../auth-server";
import type { Customer } from "../customers/customer-manager";
import { InvoiceActions } from "./invoice-actions";
import { BulkInvoiceImport } from "./invoice-intake";
import { InvoiceAdjustments, InvoiceDocuments, InvoiceSchedule, InvoiceTimeline } from "./invoice-record-panels";
import { InvoiceStatusPills } from "./invoice-status-pills";
import { CollectionHistory, GenerateReminder, ReminderReview, type CollectionRun, type ReminderDraft } from "./reminder-review";
import { displayDate, rupees, type Dispute, type Invoice, type InvoiceEvent, type InvoiceSummary, type Page,
  type Payment, type Recurrence } from "./receivables";
import styles from "./invoice-workspace.module.css";

const path = "/workspace/invoices";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Search = { after?: string; invoice?: string; dispute?: string; paymentsAfter?: string; disputesAfter?: string;
  remindersAfter?: string; runsAfter?: string; activityAfter?: string; new?: string; q?: string; status?: string; sort?: string };
const statuses = [["draft", "Draft"], ["issued", "Issued"], ["partially_paid", "Partially paid"], ["paid", "Paid"], ["overdue", "Overdue"], ["disputed", "Disputed"],
  ["cancelled", "Cancelled"], ["written_off", "Written off"]];
const sorts = [["newest", "Newest first"], ["due", "Soonest due"], ["balance", "Highest outstanding"]];

function href(search: Search) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) if (value) query.set(key, value);
  const encoded = query.toString();
  return encoded ? `${path}?${encoded}` : path;
}

async function read<T>(endpoint: string): Promise<T> {
  const response = await backendQuery(endpoint);
  if (response.status === 401) redirect("/sign-in");
  if (response.status === 404) notFound();
  if (!response.ok) throw new Error("Unable to load receivables");
  return response.json();
}

async function customerOptions(prefix: string) {
  const customers: Customer[] = [];
  let cursor: string | null = null;
  do {
    const result: Page<Customer> = await read(`${prefix}/customers?limit=100${cursor ? `&after=${cursor}` : ""}`);
    customers.push(...result.items);
    cursor = result.nextCursor;
  } while (cursor);
  return customers.filter(({ status }) => status !== "archived").sort((left, right) => left.name.localeCompare(right.name));
}

export default async function InvoicesPage({ searchParams }: { searchParams: Promise<Search> }) {
  const selection = await searchParams;
  for (const key of ["after", "invoice", "dispute", "paymentsAfter", "disputesAfter", "remindersAfter", "runsAfter", "activityAfter"] as const) {
    if (selection[key] !== undefined && !uuid.test(selection[key])) redirect(path);
  }
  const directory = { after: selection.after, q: typeof selection.q === "string" ? selection.q.trim().slice(0, 100) : undefined,
    status: statuses.find(([key]) => key === selection.status)?.[0], sort: sorts.find(([key]) => key === selection.sort)?.[0] ?? "newest" };
  const response = await authQuery("get-session");
  if (response.status === 401) redirect("/sign-in");
  if (!response.ok) throw new Error("Unable to load your session");
  const identity = await response.json();
  if (!identity) redirect("/sign-in");
  const orgId: string | null = identity.session.activeOrganizationId;
  const prefix = `/api/v1/orgs/${orgId}`;
  const list = orgId ? await backendQuery(`${prefix}/invoices${href(directory).slice(path.length)}`) : null;
  if (list?.status === 401) redirect("/sign-in");
  if (!list || list.status === 403) return <section className="grid gap-3">
    <h1 className="workspace-title">Invoices</h1><p className="workspace-subtitle">Select an organization to view invoices.</p>
  </section>;
  if (!list.ok) throw new Error("Unable to list invoices");
  const invoicePage: Page<InvoiceSummary> = await list.json();
  const role = await authQuery("organization/get-active-member-role");
  const activeRole: string = role.ok ? (await role.json()).role : "";
  const editable = allows(activeRole, "invoices");
  const canRunAgent = allows(activeRole, "agents");
  const canApprove = allows(activeRole, "approvals");
  const invoice = selection.invoice ? await read<Invoice>(`${prefix}/invoices/${selection.invoice}`) : null;
  const showDetail = Boolean(invoice || (editable && selection.new));
  const today = new Date().toISOString().slice(0, 10);
  const route = invoice ? `${prefix}/invoices/${invoice.id}` : null;
  const [buyer, customers, payments, disputes, dispute, reminders, runs, events, recurrence] = await Promise.all([
    invoice ? read<Customer>(`${prefix}/customers/${invoice.customerId}`) : null,
    editable && (selection.new || invoice?.status === "draft") ? customerOptions(prefix) : [],
    invoice?.issuedAt ? read<Page<Payment>>(`${prefix}/payments?invoiceId=${invoice.id}${selection.paymentsAfter ? `&after=${selection.paymentsAfter}` : ""}`) : null,
    invoice?.issuedAt ? read<Page<Dispute>>(`${prefix}/disputes?invoiceId=${invoice.id}${selection.disputesAfter ? `&after=${selection.disputesAfter}` : ""}`) : null,
    invoice && selection.dispute
      ? read<Dispute & { invoiceId: string }>(`${prefix}/disputes/${selection.dispute}`) : null,
    canRunAgent && invoice?.issuedAt ? read<Page<ReminderDraft>>(
      `${prefix}/reminder-drafts?invoiceId=${invoice.id}${selection.remindersAfter ? `&after=${selection.remindersAfter}` : ""}`) : null,
    canRunAgent && invoice?.issuedAt ? read<Page<CollectionRun>>(
      `${prefix}/collection-runs?invoiceId=${invoice.id}${selection.runsAfter ? `&after=${selection.runsAfter}` : ""}`) : null,
    route ? read<Page<InvoiceEvent>>(`${route}/activity${selection.activityAfter ? `?after=${selection.activityAfter}` : ""}`) : null,
    route ? read<{ schedule: Recurrence | null }>(`${route}/recurrence`) : null,
  ]);
  if (dispute && dispute.invoiceId !== invoice?.id) notFound();
  const collectionsPaused = buyer?.status === "archived" || buyer?.collectionPreference === "paused";

  return (
    <section className="grid gap-6">
      <div className={styles.pageHeading}>
        <div><h1 className="workspace-title">Invoices</h1><p className="workspace-subtitle">Track balances, payments and collection activity.</p></div>
        {editable && <Link className="primary" href={href({ ...directory, new: "1" })}><Plus size={17} aria-hidden="true" />New invoice</Link>}
      </div>
      {editable && !showDetail && <BulkInvoiceImport prefix={prefix} />}
      <div className="min-w-0">
        {!showDetail && <section className={`surface ${styles.register}`} aria-labelledby="invoice-register">
          <div className={styles.tableHeading}>
            <div><h2 id="invoice-register">All invoices</h2><p>{invoicePage.items.length} shown</p></div>
            <span className={styles.tableIcon} aria-hidden="true"><FileText size={17} /></span>
          </div>
          <form action={path} className={styles.directoryFilters} role="search" aria-label="Invoice directory filters">
            <label>Search<input type="search" name="q" maxLength={100} placeholder="Invoice number or customer" defaultValue={directory.q} /></label>
            <label>Status<select name="status" defaultValue={directory.status ?? ""}><option value="">All statuses</option>
              {statuses.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
            <label>Sort by<select name="sort" defaultValue={directory.sort}>
              {sorts.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
            <button className="secondary" type="submit">Apply filters</button>
            {(directory.q || directory.status || directory.sort !== "newest") && <Link href={path}>Clear filters</Link>}
          </form>
          {invoicePage.items.length ? <div className={styles.ledgerScroll} role="region" aria-label="Invoice directory rows" tabIndex={0}>
            <table className={styles.ledgerTable} aria-labelledby="invoice-register">
            <thead><tr>{["Invoice / Customer", "Issue date", "Due date", "Invoice amount", "GST", "Paid", "Outstanding", "Days overdue", "Status", "Invoice risk indicator"].map((label) =>
              <th scope="col" key={label}>{label}</th>)}</tr></thead>
            <tbody>{invoicePage.items.map((item) => (
              <tr key={item.id}>
                <th scope="row"><Link className={styles.invoiceLink} aria-current={item.id === invoice?.id ? "page" : undefined}
                  href={href({ ...directory, invoice: item.id })}>
                  <span>{item.number}</span><ChevronRight aria-hidden="true" size={14} />
                </Link><span className={styles.buyer}>{item.customerName}</span>
                </th>
                <td>{item.issuedAt ? displayDate(item.issuedAt.slice(0, 10)) : "—"}</td>
                <td><time dateTime={item.dueDate}>{displayDate(item.dueDate)}</time></td>
                <td>{rupees(item.totalPaise)}</td><td>{rupees(item.taxPaise)}</td><td>{rupees(item.paidPaise)}</td>
                <td className="font-semibold">{item.status === "draft" ? "—" : rupees(item.balancePaise)}</td>
                <td>{item.daysOverdue || "—"}</td>
                <td><InvoiceStatusPills invoice={item} /></td>
                <td>{item.risk ? `${item.risk.score}/100 · ${item.risk.level}` : "—"}</td>
              </tr>
            ))}</tbody>
          </table></div> : <p className={styles.empty}>{directory.q || directory.status ? "No invoices match these filters." : "No invoices on this page."}</p>}
          {(selection.after || invoicePage.nextCursor) && <nav className={styles.paging} aria-label="Invoice pages">
            {selection.after && <Link href={href({ ...directory, after: undefined })}>First page</Link>}
            {invoicePage.nextCursor && <Link href={href({ ...directory, after: invoicePage.nextCursor })}>Next page <ChevronRight size={14} aria-hidden="true" /></Link>}
          </nav>}
        </section>}
        {showDetail && <div className={styles.detail} id="invoice-detail">
          <Link className={styles.closeDetail} href={href(directory)}>
            <ArrowLeft className={styles.backIcon} size={16} aria-hidden="true" /><X className={styles.closeIcon} size={16} aria-hidden="true" />
            Back to invoices
          </Link>
          <InvoiceActions key={`${orgId}:${invoice?.id ?? "new"}`}
            prefix={prefix} invoice={invoice} customers={customers} editable={editable}
            customerName={buyer?.name} today={today}
            payments={payments?.items ?? []} disputes={disputes?.items ?? []} dispute={dispute}
            disputeLinks={Object.fromEntries(disputes?.items.map(({ id }) => [id, href({ ...selection, dispute: id })]) ?? [])}
            paymentNext={payments?.nextCursor ? href({ ...selection, paymentsAfter: payments.nextCursor }) : null}
            disputeNext={disputes?.nextCursor ? href({ ...selection, disputesAfter: disputes.nextCursor }) : null} />
          {invoice && route && <div className="grid min-w-0 gap-4">
            <InvoiceDocuments route={route} invoice={invoice} editable={editable} />
            <InvoiceAdjustments route={route} invoice={invoice} editable={editable} />
            <InvoiceSchedule route={route} schedule={recurrence?.schedule ?? null} invoice={invoice} editable={editable} />
            {events && <InvoiceTimeline events={events} next={events.nextCursor ? href({ ...selection, activityAfter: events.nextCursor }) : undefined} />}
          </div>}
          {invoice && reminders && <section id="invoice-reminders" className={`surface ${styles.reminders}`} aria-labelledby="invoice-reminders-title">
            <h2 id="invoice-reminders-title" className="text-lg font-semibold tracking-tight">Payment reminders</h2>
            {collectionsPaused || invoice.hasActiveDispute ? <p className="text-sm text-muted">
              {collectionsPaused ? "Collections are paused for this customer." : "Resolve the active dispute before sending payment reminders."}</p>
              : invoice.status === "issued" && invoice.balancePaise !== "0" && <GenerateReminder key={`${orgId}:${invoice.id}`} prefix={prefix} invoiceId={invoice.id} />}
            {!reminders.items.length && <p className="text-sm text-muted">No reminder drafts on this page.</p>}
            {reminders.items.map((draft) => canApprove && invoice.status === "issued" && invoice.balancePaise !== "0" && !collectionsPaused && !invoice.hasActiveDispute
              ? <ReminderReview key={`${draft.id}:${draft.revision}`} prefix={prefix} draft={draft} />
              : <div className="rounded-xl border border-line p-3 text-sm" key={draft.id}><strong>{draft.subject}</strong>
                <p className="text-muted">{draft.recipient} · {draft.deliveryStatus ?? draft.status}</p></div>)}
            {(selection.remindersAfter || reminders.nextCursor) && <nav className="flex gap-4 text-blue-800" aria-label="Reminder pages">
              {selection.remindersAfter && <Link href={href({ ...selection, remindersAfter: undefined })}>First page</Link>}
              {reminders.nextCursor && <Link href={href({ ...selection, remindersAfter: reminders.nextCursor })}>Next page</Link>}
            </nav>}
            {runs && (runs.items.length > 0 || selection.runsAfter) && <div className="grid gap-2">
              <h3 className="font-semibold">AI execution history</h3>
              {runs.items.map((run) => <CollectionHistory key={`${run.id}:${run.status}`} run={run} prefix={prefix} />)}
              {(selection.runsAfter || runs.nextCursor) && <nav className="flex gap-4 text-blue-800" aria-label="AI run pages">
                {selection.runsAfter && <Link href={href({ ...selection, runsAfter: undefined })}>First page</Link>}
                {runs.nextCursor && <Link href={href({ ...selection, runsAfter: runs.nextCursor })}>Next page</Link>}
              </nav>}
            </div>}
          </section>}
        </div>}
      </div>
    </section>
  );
}
