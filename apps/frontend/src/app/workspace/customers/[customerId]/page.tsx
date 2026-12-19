import Link from "next/link";
import { ArrowLeft, Building2 } from "lucide-react";
import { notFound, redirect } from "next/navigation";
import { backendQuery } from "../../../auth-server";
import { NewRequest } from "../../approvals/approval-controls";
import { displayDate, rupees, statusLabel } from "../../invoices/receivables";
import { workspaceAccess } from "../../workspace-server";
import { ProfileActions } from "../customer-manager";
import { basisPercentage, customerPath, profileHref, tabs, type Contact, type Customer, type CustomerTab, type FinanceSummary } from "../customer-data";
import { CustomerContacts, CustomerNoteForm, PromiseForm, PromiseOutcome } from "../profile-actions";
import styles from "../customers.module.css";

type Entry = {
  id: string; invoiceId?: string; number?: string; dueDate?: string; date?: string; resolvedOn?: string; status?: string;
  amountPaise?: string; totalPaise?: string; balancePaise?: string; score?: number; level?: string; reasons?: string[];
  name?: string; reason?: string; note?: string; invoiceCount?: number; reversed?: boolean; subject?: string; recipient?: string; actor?: string; action?: string;
};
type Profile = {
  customer: Customer;
  summary?: FinanceSummary;
  contacts?: Contact[];
  notes?: { id: string; body: string; createdAt: string; actor: string | null }[];
  trends?: { month: string; invoicedPaise: string; collectedPaise: string }[];
  items?: Entry[]; total?: number; page: number; pageSize: number; calculatedOn?: string; version?: string;
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const monthName = new Intl.DateTimeFormat("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
const timeName = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" });

export default async function CustomerProfile({ params, searchParams }: {
  params: Promise<{ customerId: string }>; searchParams: Promise<{ tab?: string; page?: string }>;
}) {
  const [{ customerId }, search, workspace] = await Promise.all([params, searchParams, workspaceAccess("customers")]);
  if (!uuid.test(customerId)) notFound();
  const { activeId, canManage } = workspace;
  if (!activeId) return <div className={styles.page}><Link href={customerPath} className={styles.textLink}>Customers</Link>
    <p className={styles.empty}>Select an organization to open a customer profile.</p></div>;
  const active = tabs.find(([key]) => key === search.tab) ?? tabs[0];
  const [tab, label] = active;
  const prefix = `/api/v1/orgs/${activeId}/customers/${customerId}`;
  const [communications, approvals] = await Promise.all([workspaceAccess("agents"), workspaceAccess("approvals")]);
  const canReadCommunications = communications.canManage;
  const canRequestApproval = approvals.canManage;
  const restricted = tab === "communications" && !canReadCommunications;
  const query = new URLSearchParams({ tab });
  if (typeof search.page === "string") query.set("page", search.page);
  const response = await backendQuery(restricted ? prefix : `${prefix}/profile?${query}`).catch(() => null);
  if (response?.status === 401) redirect("/sign-in");
  if (response?.status === 404) notFound();
  if (!response?.ok) return <div className={styles.page}><Link href={customerPath} className={styles.textLink}>Customers</Link>
    <p role="alert" className={styles.empty}>The customer profile could not be loaded.</p>
    <Link href={profileHref(customerId, tab)} className="secondary w-fit">Reload profile</Link></div>;
  const payload = await response.json();
  const profile: Profile = restricted ? { customer: payload, page: 1, pageSize: 20 } : payload;
  const { customer } = profile;

  return <section className={styles.page}>
    <Link className={styles.back} href={customerPath}><ArrowLeft size={16} aria-hidden="true" />Customers</Link>
    <header className={`surface ${styles.profileHeader}`}>
      <div className={styles.profileIdentity}><span><Building2 size={23} aria-hidden="true" /></span><div>
        <h1 className="workspace-title">{customer.name}</h1>
        {customer.companyName && <p className="workspace-subtitle">{customer.companyName}</p>}
      </div></div>
      <div className={styles.actions}><span className="status-tag" data-tone={customer.status === "active" ? "green" : "slate"}>
        {customer.status === "active" ? "Active" : "Archived"}</span>
        {customer.collectionPreference === "paused" && <span className="status-tag" data-tone="amber">Collections paused</span>}</div>
    </header>
    {tab === "overview" && canManage && <ProfileActions organization={activeId} customer={customer} />}
    {tab === "overview" && canRequestApproval && customer.status === "active" && customer.collectionPreference === "email" &&
      <NewRequest endpoint={"/api/v1/orgs/" + activeId + "/approval-requests"} resourceId={customer.id} type="workflow" />}
    <nav className={`surface ${styles.tabs}`} aria-label="Customer profile">
      {tabs.map(([key, title]) => <Link key={key} href={profileHref(customerId, key)} prefetch={false}
        aria-current={tab === key ? "page" : undefined}>{title}</Link>)}
    </nav>
    <div className={styles.heading}><h2 className={styles.sectionTitle}>{label}</h2></div>
    {restricted ? <p className={styles.empty}>Communication history is visible to organization owners and admins.</p>
      : <TabContent profile={profile} tab={tab} prefix={prefix} manager={canManage} />}
    <ProfilePages profile={profile} tab={tab} />
  </section>;
}

function FinancialCards({ summary }: { summary: FinanceSummary }) {
  const cards = [
    ["Lifetime invoiced", rupees(summary.invoicedPaise)],
    ["Total collected", rupees(summary.collectedPaise)],
    ["Outstanding balance", rupees(summary.outstandingPaise)],
    ["Overdue balance", rupees(summary.overduePaise)],
    ["Average payment delay", summary.averageDelayHundredths === null ? "Unavailable" : `${summary.averageDelayHundredths / 100} days`],
    ["On-time payment", basisPercentage(summary.onTimeBps)],
    ["Credit utilization", basisPercentage(summary.utilizationBps)],
    ["Broken promises", summary.brokenPromises],
  ];
  return <dl className={styles.financialCards}>{cards.map(([label, value]) =>
    <div className="surface" key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

function TabContent({ profile, tab, prefix, manager }: { profile: Profile; tab: CustomerTab; prefix: string; manager: boolean }) {
  const { customer, summary, items = [] } = profile;
  if (tab === "documents") return items.length ? <ul className={`surface ${styles.panel} ${styles.records}`}>
    {items.map((document) => <li key={`${document.invoiceId}/${document.id}`}>
      <div><strong>{document.name}</strong><p className={styles.muted}>Invoice {document.number}</p></div>
      <a className="secondary" aria-label={`Download ${document.name}`}
        href={`/api/v1/orgs/${customer.organizationId}/invoices/${document.invoiceId}/documents/${document.id}`}>Download</a>
    </li>)}
  </ul> : <p className={styles.empty}>No invoice documents on this page. Attach files from the invoice workspace.</p>;
  if (tab === "overview" && summary) return <>
    <FinancialCards summary={summary} />
    <div className={styles.split}>
      <section className={`surface ${styles.panel}`}><h3>Business and billing</h3>
        <dl className={styles.metadata}>
          <div><dt>Contact person</dt><dd>{customer.contactPerson ?? "Unspecified"}</dd></div>
          <div><dt>Billing email</dt><dd>{customer.email ?? "Unspecified"}</dd></div>
          <div><dt>Phone</dt><dd>{customer.phone ?? "Unspecified"}</dd></div>
          <div><dt>GSTIN</dt><dd>{customer.gstin ?? "Unspecified"}</dd></div>
          <div><dt>Billing address</dt><dd className={styles.address}>{customer.billingAddress ?? "Unspecified"}</dd></div>
          <div><dt>Payment terms</dt><dd>{customer.paymentTermsDays === null ? "Unspecified" : `${customer.paymentTermsDays} days`}</dd></div>
          <div><dt>Credit limit</dt><dd>{customer.creditLimitPaise === null ? "Unspecified" : rupees(customer.creditLimitPaise)}</dd></div>
          <div><dt>Customer category</dt><dd className="capitalize">{customer.category}</dd></div>
          <div><dt>Last payment</dt><dd>{summary.lastPaymentDate ? displayDate(summary.lastPaymentDate) : "No payments"}</dd></div>
        </dl>
      </section>
      <section className={`surface ${styles.panel}`}><h3>Additional contacts</h3>
        <CustomerContacts prefix={prefix} contacts={profile.contacts ?? []} manager={manager} />
      </section>
    </div>
    {manager && <section className={`surface ${styles.panel}`}><h3>Internal notes</h3>
      <CustomerNoteForm prefix={prefix} />
      {profile.notes?.length ? <ul className={styles.records}>{profile.notes.map((note) => <li key={note.id}>
        <div><p className={styles.address}>{note.body}</p>
          <small className={styles.muted}>{note.actor ?? "Former user"} · {timeName.format(new Date(note.createdAt))}</small></div>
      </li>)}</ul> : <p className={styles.muted}>No internal notes yet.</p>}
    </section>}
  </>;
  if (tab === "payment-behavior" && summary) return <>
    <FinancialCards summary={summary} />
    <p className={styles.muted}>Delay and on-time rate use the final receipt date for fully paid invoices. Early payments add zero days of delay.</p>
    <Trends rows={profile.trends ?? []} />
  </>;
  return <>
    {tab === "risk-analysis" && <p className={styles.muted}>Open invoices are scored by days overdue and active disputes. The highest score determines customer risk.
      {profile.calculatedOn && ` Calculated ${displayDate(profile.calculatedOn)} using ${profile.version}.`}</p>}
    {tab === "payment-promises" && manager && <section className={`surface ${styles.panel}`}><h3>Record a payment promise</h3>
      <p className={styles.muted}>Promises track commitments. Record actual receipts on the invoice.</p><PromiseForm prefix={prefix} />
    </section>}
    <RecordList items={items} tab={tab} prefix={prefix} manager={manager} />
  </>;
}

function Trends({ rows }: { rows: NonNullable<Profile["trends"]> }) {
  const max = rows.flatMap((row) => [row.invoicedPaise, row.collectedPaise])
    .reduce((peak, value) => BigInt(value) > peak ? BigInt(value) : peak, BigInt(0));
  return <section className={`surface ${styles.panel}`}><h3>Historical payment trends</h3>
    {!max ? <p className={styles.muted}>No invoices or payments in the last 12 months.</p>
      : <ul className={styles.trends}>{rows.map((row) => <li key={row.month}>
        <strong>{monthName.format(new Date(`${row.month}-01T00:00:00Z`))}</strong>
        <div>{([["Invoiced", row.invoicedPaise], ["Collected", row.collectedPaise]] as const).map(([label, amount]) =>
          <div key={label} className={styles.trend} data-series={label}>
            <span>{label}</span><span className={styles.track} aria-hidden="true"><span
              style={{ width: `${Number(BigInt(amount) * BigInt(10000) / max) / 100}%` }} /></span><strong>{rupees(amount)}</strong>
          </div>)}</div>
      </li>)}</ul>}
  </section>;
}

const timelineLabels: Record<string, string> = {
  "customer.created": "Customer created", "customer.updated": "Customer updated", "customer.archived": "Customer archived",
  "customer.restored": "Customer restored", "customer.contact_changed": "Contact changed", "customer.note_added": "Internal note added",
  "customer.promise_recorded": "Payment promise recorded", "customer.promise_resolved": "Payment promise outcome recorded",
  "invoice.created": "Invoice drafted", "invoice.updated": "Invoice updated", "invoice.issued": "Invoice issued",
  "payment.recorded": "Payment recorded", "dispute.opened": "Dispute opened", "dispute.transitioned": "Dispute status changed",
};

function RecordList({ items, tab, prefix, manager }: { items: Entry[]; tab: CustomerTab; prefix: string; manager: boolean }) {
  const empty: Partial<Record<CustomerTab, string>> = {
    invoices: "No invoices for this customer.", payments: "No payments have been recorded.",
    "risk-analysis": "No open receivables to score.", communications: "No reminder drafts or delivery activity.",
    "payment-promises": "No payment promises recorded.", disputes: "No disputes for this customer.", "activity-timeline": "No activity recorded.",
  };
  if (!items.length) return <p className={styles.empty}>{empty[tab] ?? "No records on this page."}</p>;
  return <ul className={`surface ${styles.panel} ${styles.records}`}>{items.map((entry) => {
    const invoice = entry.invoiceId ?? (tab === "invoices" || tab === "risk-analysis" ? entry.id : null);
    const title = entry.subject ?? entry.number ?? (tab === "payments" ? (entry.reversed ? "Payment reversed" : "Payment received")
      : tab === "payment-promises" ? "Payment promise" : timelineLabels[entry.action ?? ""] ?? entry.action ?? "Activity");
    const detail = entry.reasons?.join(" · ") || entry.reason || entry.note || entry.recipient
      || (entry.invoiceCount ? `Applied to ${entry.invoiceCount} ${entry.invoiceCount === 1 ? "invoice" : "invoices"}` : entry.actor);
    const amount = entry.amountPaise ?? entry.balancePaise;
    const date = entry.dueDate ?? entry.date;
    const status = entry.level ? `${entry.level} · ${entry.score}/100`
      : entry.status ? (statusLabel[entry.status as keyof typeof statusLabel] ?? entry.status.replaceAll("_", " ")) : null;
    const link = tab === "payments" ? `/workspace/payments/${entry.id}`
      : invoice ? `/workspace/invoices?invoice=${invoice}${tab === "disputes" ? `&dispute=${entry.id}` : ""}` : null;
    return <li key={entry.id}>
      <div>{link ? <Link href={link} className={styles.textLink}>{title}</Link> : <strong>{title}</strong>}
        {detail && <p className={styles.muted}>{detail}</p>}
        {entry.totalPaise && <p className={styles.muted}>Invoice total {rupees(entry.totalPaise)}</p>}
        {date && <p className={styles.muted}>{entry.dueDate ? "Due " : ""}{date.length > 10
          ? timeName.format(new Date(date)) : displayDate(date)}</p>}
        {entry.resolvedOn && <p className={styles.muted}>Outcome recorded {displayDate(entry.resolvedOn)}</p>}
      </div>
      <div className={styles.recordAside}>{amount && <strong>{rupees(amount)}</strong>}
        {status && <span className="status-tag" data-tone={entry.level === "High" || entry.status === "broken" ? "rose" : "indigo"}>{status}</span>}
      </div>
      {tab === "payment-promises" && manager && (entry.status === "open" || entry.status === "broken")
        && <PromiseOutcome prefix={prefix} id={entry.id} />}
    </li>;
  })}</ul>;
}

function ProfilePages({ profile, tab }: { profile: Profile; tab: CustomerTab }) {
  const pages = Math.max(1, Math.ceil((profile.total ?? 0) / profile.pageSize));
  if (pages === 1 && profile.page === 1) return null;
  return <nav className={styles.actions} aria-label="Profile pages">
    {profile.page > 1 && <Link className="secondary" href={profileHref(profile.customer.id, tab, Math.min(pages, profile.page - 1))}>Previous page</Link>}
    <span className={styles.muted}>Page {profile.page} of {pages}</span>
    {profile.page < pages && <Link className="secondary" href={profileHref(profile.customer.id, tab, profile.page + 1)}>Next page</Link>}
  </nav>;
}
