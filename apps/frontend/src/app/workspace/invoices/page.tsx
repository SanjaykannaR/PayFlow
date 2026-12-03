import Link from "next/link";
import { ArrowLeft, ChevronRight, FileText, Plus, X } from "lucide-react";
import { notFound, redirect } from "next/navigation";
import { authQuery, backendQuery } from "../../auth-server";
import type { Customer } from "../customers/customer-manager";
import { InvoiceActions } from "./invoice-actions";
import { CollectionHistory, GenerateReminder, ReminderReview, type CollectionRun, type ReminderDraft } from "./reminder-review";
import { displayDate, invoiceStatus, rupees, type Dispute, type Invoice, type InvoiceSummary, type Page, type Payment } from "./receivables";
import styles from "./invoice-workspace.module.css";

const path = "/workspace/invoices";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Search = { after?: string; invoice?: string; dispute?: string; paymentsAfter?: string; disputesAfter?: string;
  remindersAfter?: string; runsAfter?: string; new?: string };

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
  return customers.sort((left, right) => left.name.localeCompare(right.name));
}

export default async function InvoicesPage({ searchParams }: { searchParams: Promise<Search> }) {
  const selection = await searchParams;
  for (const key of ["after", "invoice", "dispute", "paymentsAfter", "disputesAfter", "remindersAfter", "runsAfter"] as const) {
    if (selection[key] !== undefined && !uuid.test(selection[key])) redirect(path);
  }
  const response = await authQuery("get-session");
  if (response.status === 401) redirect("/sign-in");
  if (!response.ok) throw new Error("Unable to load your session");
  const identity = await response.json();
  if (!identity) redirect("/sign-in");
  const orgId: string | null = identity.session.activeOrganizationId;
  const prefix = `/api/v1/orgs/${orgId}`;
  const list = orgId ? await backendQuery(`${prefix}/invoices${selection.after ? `?after=${selection.after}` : ""}`) : null;
  if (list?.status === 401) redirect("/sign-in");
  if (!list || list.status === 403) return <section className="grid gap-3">
    <h1 className="workspace-title">Invoices</h1><p className="workspace-subtitle">Select an organization to view invoices.</p>
  </section>;
  if (!list.ok) throw new Error("Unable to list invoices");
  const invoicePage: Page<InvoiceSummary> = await list.json();
  const role = await authQuery("organization/get-active-member-role");
  const activeRole: string = role.ok ? (await role.json()).role : "";
  const editable = activeRole.split(",").some((entry) => entry === "owner" || entry === "admin");
  const invoice = selection.invoice ? await read<Invoice>(`${prefix}/invoices/${selection.invoice}`) : null;
  const summary = invoicePage.items.find(({ id }) => id === invoice?.id);
  const showDetail = Boolean(invoice || (editable && selection.new));
  const today = new Date().toISOString().slice(0, 10);
  const [buyer, customers, payments, disputes, dispute, reminders, runs] = await Promise.all([
    invoice && !summary ? read<Customer>(`${prefix}/customers/${invoice.customerId}`) : null,
    editable && (selection.new || invoice?.status === "draft") ? customerOptions(prefix) : [],
    invoice?.status === "issued" ? read<Page<Payment>>(`${prefix}/payments?invoiceId=${invoice.id}${selection.paymentsAfter ? `&after=${selection.paymentsAfter}` : ""}`) : null,
    invoice?.status === "issued" ? read<Page<Dispute>>(`${prefix}/disputes?invoiceId=${invoice.id}${selection.disputesAfter ? `&after=${selection.disputesAfter}` : ""}`) : null,
    invoice && selection.dispute
      ? read<Dispute & { invoiceId: string }>(`${prefix}/disputes/${selection.dispute}`) : null,
    editable && invoice?.status === "issued" ? read<Page<ReminderDraft>>(
      `${prefix}/reminder-drafts?invoiceId=${invoice.id}${selection.remindersAfter ? `&after=${selection.remindersAfter}` : ""}`) : null,
    editable && invoice?.status === "issued" ? read<Page<CollectionRun>>(
      `${prefix}/collection-runs?invoiceId=${invoice.id}${selection.runsAfter ? `&after=${selection.runsAfter}` : ""}`) : null,
  ]);
  if (dispute && dispute.invoiceId !== invoice?.id) notFound();

  return (
    <section className="grid gap-6">
      <div className={styles.pageHeading}>
        <div><h1 className="workspace-title">Invoices</h1><p className="workspace-subtitle">Track balances, payments and collection activity.</p></div>
        {editable && <Link className="primary" href={href({ after: selection.after, new: "1" })}><Plus size={17} aria-hidden="true" />New invoice</Link>}
      </div>
      <div className={styles.workspace} data-detail={showDetail}>
        <section className={`surface ${styles.register}`} aria-labelledby="invoice-register">
          <div className={styles.tableHeading}>
            <div><h2 id="invoice-register">All invoices</h2><p>{invoicePage.items.length} shown</p></div>
            <span className={styles.tableIcon}><FileText size={17} aria-hidden="true" /></span>
          </div>
          {invoicePage.items.length ? <table className={styles.table} aria-labelledby="invoice-register">
            <thead><tr><th scope="col">Invoice / Customer</th><th className={styles.dueCell} scope="col">Due date</th>
              <th scope="col">Status</th><th scope="col" className={styles.balance}>Outstanding</th></tr></thead>
            <tbody>{invoicePage.items.map((item) => {
              const status = invoiceStatus(item, today, item.hasActiveDispute);
              return <tr key={item.id} data-selected={item.id === invoice?.id}>
                <th scope="row"><Link className={styles.invoiceLink} aria-current={item.id === invoice?.id ? "page" : undefined}
                  href={href({ after: selection.after, invoice: item.id })}>
                  <span>{item.number}</span><ChevronRight aria-hidden="true" size={14} />
                </Link><span className={styles.buyer}>{item.customerName}</span>
                  <time className={styles.mobileDate} dateTime={item.dueDate}>{displayDate(item.dueDate)}</time>
                </th>
                <td className={styles.dueCell}><time dateTime={item.dueDate}>{displayDate(item.dueDate)}</time></td>
                <td><span className="status-tag" data-tone={status.tone}>{status.label}</span></td>
                <td className={styles.balance}>{item.status === "draft" ? "—" : rupees(item.balancePaise)}</td>
              </tr>;
            })}</tbody>
          </table> : <p className={styles.empty}>No invoices on this page.</p>}
          {(selection.after || invoicePage.nextCursor) && <nav className={styles.paging} aria-label="Invoice pages">
            {selection.after && <Link href={path}>First page</Link>}
            {invoicePage.nextCursor && <Link href={href({ after: invoicePage.nextCursor })}>Next page <ChevronRight size={14} aria-hidden="true" /></Link>}
          </nav>}
        </section>
        {showDetail && <div className={styles.detail} id="invoice-detail">
          <Link className={styles.closeDetail} href={href({ after: selection.after })}>
            <ArrowLeft className={styles.backIcon} size={16} aria-hidden="true" /><X className={styles.closeIcon} size={16} aria-hidden="true" />
            Back to invoices
          </Link>
          <InvoiceActions key={`${orgId}:${invoice?.id ?? "new"}`}
            prefix={prefix} invoice={invoice} customers={customers} editable={editable}
            customerName={summary?.customerName ?? buyer?.name} today={today} hasActiveDispute={summary?.hasActiveDispute}
            payments={payments?.items ?? []} disputes={disputes?.items ?? []} dispute={dispute}
            disputeLinks={Object.fromEntries(disputes?.items.map(({ id }) => [id, href({ ...selection, dispute: id })]) ?? [])}
            paymentNext={payments?.nextCursor ? href({ ...selection, paymentsAfter: payments.nextCursor }) : null}
            disputeNext={disputes?.nextCursor ? href({ ...selection, disputesAfter: disputes.nextCursor }) : null} />
          {invoice && reminders && <section id="invoice-reminders" className={`surface ${styles.reminders}`} aria-labelledby="invoice-reminders-title">
            <h2 id="invoice-reminders-title" className="text-lg font-semibold tracking-tight">Payment reminders</h2>
            {invoice.balancePaise !== "0" && <GenerateReminder key={`${orgId}:${invoice.id}`} prefix={prefix} invoiceId={invoice.id} />}
            {!reminders.items.length && <p className="text-sm text-muted">No reminder drafts on this page.</p>}
            {reminders.items.map((draft) => <ReminderReview key={`${draft.id}:${draft.revision}`} draft={draft} prefix={prefix} />)}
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
