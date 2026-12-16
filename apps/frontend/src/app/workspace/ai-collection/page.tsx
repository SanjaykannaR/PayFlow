import Link from "next/link";
import { redirect } from "next/navigation";
import { backendQuery } from "../../auth-server";
import { displayDate, rupees } from "../invoices/receivables";
import { CollectionHistory, GenerateReminder, ReminderReview, type CollectionRun, type ReminderDraft } from "../invoices/reminder-review";
import { workspaceAccess } from "../workspace-server";
import { FollowUp } from "./follow-up";
import styles from "./collections.module.css";

const path = "/workspace/ai-collection";
const tabs = {
  queue: "Collection Queue", drafts: "Reminder Drafts", scheduled: "Scheduled Follow-ups",
  communications: "Communications", promises: "Payment Promises", activity: "Agent Activity",
} as const;
type Tab = keyof typeof tabs;
type Basic = { id: string; number: string; customer: string; customerId: string };
type QueueItem = Basic & { dueDate: string; balancePaise: string; daysOverdue: number; risk: string | null;
  score: number | null; preference: string; hasEmail: boolean; disputed: boolean; highPriority: boolean };
type Draft = ReminderDraft & { invoiceId: string; invoiceNumber: string; customer: string;
  recommendedOn: string | null; language: string; approvalRequestedAt: string | null };
type Schedule = { invoiceId: string; number: string; customer: string; language: string; scheduledOn: string; status: string; attempts: number };
type Communication = Basic & { invoiceId: string; draftId: string; recipient: string; subject: string; date: string; status: string };
type PromiseRow = { id: string; customerId: string; customer: string; dueDate: string; amountPaise: string; status: string };
type Run = CollectionRun & { invoiceId: string; number: string; customer: string; source: string; language: string;
  outcome: string | null; promptTokens: number | null; completionTokens: number | null };
type Dashboard = Record<"followUp" | "highPriority" | "drafts" | "pendingApprovals" | "scheduled" | "promises" | "sent" |
  "queued" | "failed" | "uncertain" | "recentSent" | "recentRecoveredInvoices", number> & { recentPaidPaise: string };
const readable = (text: string) => text.replaceAll("_", " ");
const languageName = (language: string) => language === "ta" ? "Tamil" : "English";
const dates = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });

function InvoiceLink({ id, number }: { id: string; number: string }) {
  return <Link className={styles.link} href={"/workspace/invoices?invoice=" + id}>{number}</Link>;
}

function Counters({ dashboard }: { dashboard: Dashboard }) {
  return <>
    <dl className={styles.grid}>{([
      ["Invoices requiring follow-up", dashboard.followUp], ["High-priority collections", dashboard.highPriority],
      ["AI-generated reminders", dashboard.drafts], ["Pending approvals", dashboard.pendingApprovals],
      ["Scheduled follow-ups", dashboard.scheduled], ["Open payment promises", dashboard.promises],
    ] as const).map(([label, value]) => <div key={label} className={`surface ${styles.card}`}>
      <dt>{label}</dt><dd className={styles.value}>{value}</dd>
    </div>)}</dl>
    <div className={styles.grid}>
      <section className={`surface ${styles.card} ${styles.stack}`}><h2>Reminder delivery status</h2>
        <p>{dashboard.sent} sent · {dashboard.queued} queued or sending</p>
        <p>{dashboard.failed} failed or blocked · {dashboard.uncertain} awaiting reconciliation</p>
      </section>
      <section className={`surface ${styles.card} ${styles.stack}`}><h2>Collection performance · last 30 days</h2>
        <p>{dashboard.recentSent} reminders sent</p>
        <p>{rupees(dashboard.recentPaidPaise)} applied to {dashboard.recentRecoveredInvoices} invoices on later dates after reminders</p>
      </section>
    </div>
  </>;
}

function Items({ tab, items, prefix, today, selected }: { tab: Tab; items: unknown[]; prefix: string; today: string; selected?: string }) {
  if (!items.length) return <p>No records in {tabs[tab].toLowerCase()}.</p>;
  switch (tab) {
    case "queue": return <div className={styles.stack}>{(items as QueueItem[]).map((item) => <section className={`surface ${styles.card} ${styles.stack}`} key={item.id}>
      <div className={styles.row}><h3><InvoiceLink id={item.id} number={item.number} /> · {item.customer}</h3><strong>{rupees(item.balancePaise)}</strong></div>
      <p>{item.daysOverdue > 0 ? item.daysOverdue + " days overdue" : "Due " + displayDate(item.dueDate)}
        {" · "}{item.risk ? readable(item.risk) + (item.score === null ? " risk history" : " risk · " + item.score + "/100") : "Risk assessment pending"}
        {item.highPriority && " · High priority"}</p>
      {item.disputed ? <><p>Active dispute · Human review required</p><GenerateReminder prefix={prefix} invoiceId={item.id} disputed /></>
        : item.preference === "email" && item.hasEmail ? <div className={styles.actions}>
          <GenerateReminder prefix={prefix} invoiceId={item.id} /><FollowUp prefix={prefix} invoiceId={item.id} today={today} />
        </div> : <p>{item.preference === "paused" ? "Collections paused" : "Billing email required"}</p>}
    </section>)}</div>;
    case "drafts": return <div className={styles.stack}>{(items as Draft[]).map((draft) => <details key={draft.id} open={selected === draft.id}
      id={draft.id} className={`surface ${styles.card}`}>
      <summary>
        <strong>{draft.invoiceNumber} · {draft.customer}</strong>{" · "}{languageName(draft.language)}
        {draft.tone && " · " + draft.tone}{" · "}{readable(draft.deliveryStatus ?? (draft.status === "draft" ? "pending approval" : draft.status))}
      </summary>
      <div className={`mt-3 ${styles.stack}`}>
        {draft.recommendedOn && <p>Recommended follow-up {displayDate(draft.recommendedOn)}</p>}
        <ReminderReview key={draft.id + ":" + draft.revision} prefix={prefix} draft={draft} />
        {draft.recommendedOn && draft.status !== "settled" && <FollowUp prefix={prefix} invoiceId={draft.invoiceId}
          today={today} date={draft.recommendedOn} language={draft.language} />}
      </div>
    </details>)}</div>;
    case "scheduled": return <div className={styles.stack}>{(items as Schedule[]).map((item) => <section key={item.invoiceId} className={`surface ${styles.card} ${styles.stack}`}>
      <h3><InvoiceLink id={item.invoiceId} number={item.number} /> · {item.customer}</h3>
      <p>{displayDate(item.scheduledOn)} · {languageName(item.language)} · {readable(item.status)} · {item.attempts} attempts</p>
      {item.status !== "running" && <FollowUp prefix={prefix} invoiceId={item.invoiceId} today={today}
        date={item.scheduledOn} language={item.language} cancel={item.status === "scheduled"} />}
    </section>)}</div>;
    case "communications": return <div className={styles.stack}>{(items as Communication[]).map((item) => <section key={item.id} className={`surface ${styles.card} ${styles.stack}`}>
      <h3>{item.subject}</h3>
      <p><InvoiceLink id={item.invoiceId} number={item.number} /> · {item.customer} · {item.recipient}</p>
      <p>{readable(item.status)} · {dates.format(new Date(item.date))}</p>
      <Link className={styles.link} href={path + "?tab=drafts&draft=" + item.draftId}>Review delivery</Link>
    </section>)}</div>;
    case "promises": return <div className={styles.stack}>{(items as PromiseRow[]).map((item) => <section key={item.id} className={`surface ${styles.card} ${styles.stack}`}>
      <h3>{item.customer}</h3><p>{rupees(item.amountPaise)} · Due {displayDate(item.dueDate)} · {item.status}</p>
      <Link className={styles.link} href={"/workspace/customers/" + item.customerId + "?tab=payment-promises"}>Manage payment promises</Link>
    </section>)}</div>;
    case "activity": return <div className={styles.stack}>{(items as Run[]).map((item) => <section key={item.id} id={"run-" + item.id} className={`surface ${styles.card} ${styles.stack}`}>
      <h3><InvoiceLink id={item.invoiceId} number={item.number} /> · {item.customer}</h3>
      <p>{readable(item.source)} · {languageName(item.language)}{item.outcome && " · " + readable(item.outcome)}</p>
      <p>Prompt {item.promptTokens ?? "—"} · Completion {item.completionTokens ?? "—"} tokens</p>
      <CollectionHistory prefix={prefix} run={item} />
    </section>)}</div>;
  }
}

export default async function CollectionPage({ searchParams }: { searchParams: Promise<{ tab?: string; page?: string; draft?: string; run?: string }> }) {
  const [{ activeId, canManage }, search] = await Promise.all([workspaceAccess("agents"), searchParams]);
  const selectedTab = typeof search.tab === "string" && Object.hasOwn(tabs, search.tab) ? search.tab as Tab : "queue";
  const page = typeof search.page === "string" && /^[1-9][0-9]{0,3}$/.test(search.page) ? search.page : "1";
  const selected = typeof search.draft === "string" && /^[0-9a-f-]{36}$/i.test(search.draft) ? search.draft : undefined;
  const selectedRun = typeof search.run === "string" && /^[0-9a-f-]{36}$/i.test(search.run) ? search.run : undefined;
  if (!activeId || !canManage) return <section><h1 className="workspace-title">AI Collection</h1>
    <p>{activeId ? "This module is available to organization owners and admins." : "Select an organization to open AI Collection."}</p></section>;
  const prefix = "/api/v1/orgs/" + activeId;
  const [response, target, runResponse] = await Promise.all([
    backendQuery(prefix + "/collection-workspace?" + new URLSearchParams({ tab: selectedTab, page })),
    selectedTab === "drafts" && selected ? backendQuery(prefix + "/reminder-drafts/" + selected) : null,
    selectedTab === "activity" && selectedRun ? backendQuery(prefix + "/collection-runs/" + selectedRun) : null,
  ]);
  if (response.status === 401) redirect("/sign-in");
  if (!response.ok) throw new Error("Could not load the collection workspace");
  const report: { dashboard: Dashboard; items: unknown[]; page: number; hasMore: boolean; today: string } = await response.json();
  const highlighted: Draft | null = target?.ok ? await target.json() : null;
  const run: (Omit<CollectionRun, "id"> & { runId: string; invoiceId: string }) | null = runResponse?.ok ? await runResponse.json() : null;
  const items = highlighted ? [highlighted, ...(report.items as Draft[]).filter((item) => item.id !== highlighted.id)] : report.items;
  return <section className={styles.page}>
    <div className={styles.row}><h1 className="workspace-title">AI Collection</h1>
      <Link className="secondary" href={path + "?tab=" + selectedTab + "&page=" + report.page}>Refresh</Link></div>
    <Counters dashboard={report.dashboard} />
    <nav aria-label="Collection tabs" className={styles.tabs}>{Object.entries(tabs).map(([tab, label]) =>
      <Link key={tab} className="secondary" href={path + "?tab=" + tab} aria-current={selectedTab === tab ? "page" : undefined}>{label}</Link>)}</nav>
    <h2 className={styles.heading}>{tabs[selectedTab]}</h2>
    {runResponse && <section className={`surface ${styles.card} ${styles.stack}`}>
      <h3>Linked agent run</h3>
      {run ? <><Link className={styles.link} href={"/workspace/invoices?invoice=" + run.invoiceId}>View linked invoice</Link>
        <CollectionHistory prefix={prefix} run={{ ...run, id: run.runId }} /></> : <p role="alert">The linked run is unavailable.</p>}
    </section>}
    <Items tab={selectedTab} items={items} prefix={prefix} today={report.today} selected={selected} />
    <nav aria-label="Collection pages" className={styles.actions}>
      {report.page > 1 && <Link className="secondary" href={path + "?tab=" + selectedTab + "&page=" + (report.page - 1)}>Previous page</Link>}
      {report.hasMore && <Link className="secondary" href={path + "?tab=" + selectedTab + "&page=" + (report.page + 1)}>Next page</Link>}
    </nav>
  </section>;
}
