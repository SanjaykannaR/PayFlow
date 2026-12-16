import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { backendQuery } from "../../auth-server";
import { workspaceAccess } from "../workspace-server";
import { ForecastView } from "./cash-charts";
import { AssumptionSummary, CashExplanation, CashSettingsForms, EntryEditor, ExpectedDateEditor, OccurrenceForm, SaveSnapshot, WhatIf } from "./cash-controls";
import { cashApi, categories, daysOptions, displayDate, frequencies, money, path, timestamp,
  type Entry, type Horizon, type List, type Report, type Snapshot } from "./cash-data";
import styles from "./cash-flow.module.css";

const tabs = { forecast: "Forecast", entries: "Expenses and income", simulator: "What-if simulator", history: "Snapshot history" };
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

async function get<T>(endpoint: string): Promise<T> {
  const response = await backendQuery(endpoint);
  if (response.status === 401) redirect("/sign-in");
  if (response.status === 403 || response.status === 404) notFound();
  if (!response.ok) throw new Error("Cash Flow is unavailable");
  return response.json();
}

async function EntryDirectory({ endpoint, report, after, canManage }: { endpoint: string; report: Report; after?: string; canManage: boolean }) {
  const entries = await get<List<Entry>>(endpoint + "/entries" + (after ? "?after=" + after : ""));
  const href = path + "?tab=entries&days=" + report.days;
  return <div className={styles.stack}>
    {canManage && <section className={`surface ${styles.card} ${styles.stack}`}><h2>New expense or income</h2><EntryEditor endpoint={endpoint} /></section>}
    <section className={`surface ${styles.card} ${styles.stack}`}><h2>Expense and income plans</h2>
      {!entries.items.length && <p className="text-muted">No expenses or other income recorded.</p>}
      {entries.items.map((entry) => {
        const first = report.obligations.find(({ id }) => id === entry.id);
        const closed = entry.frequency === "once" && entry.history.length > 0;
        const status = closed ? entry.history[0].state === "cancelled" ? "Cancelled" : entry.category === "income" ? "Received" : "Paid"
          : first && first.dueOn < report.asOf ? "Overdue" : entry.frequency === "once" ? "Planned"
          : !first && entry.endsOn && entry.endsOn <= report.asOf ? "Ended" : "Recurring";
        return <details key={entry.id} className={styles.plan}>
          <summary>{entry.name} · {money(entry.amountPaise)} · {status}</summary>
          <div className={styles.stack}>
            <p className="text-muted">{categories[entry.category]} · {frequencies[entry.frequency]} · First due {displayDate(entry.dueOn)}
              {entry.endsOn && " · Last recurrence " + displayDate(entry.endsOn)}</p>
            {first && <p>Next open occurrence {displayDate(first.dueOn)}</p>}
            {canManage && !closed && <>
              <EntryEditor key={entry.version} endpoint={endpoint} entry={entry} />
              <OccurrenceForm key={first?.dueOn ?? "other-occurrence"} endpoint={endpoint} entry={entry} today={report.asOf} dueOn={first?.dueOn} />
            </>}
            {!!entry.history.length && <section><h3>Recent payment status</h3>
              <ul className={styles.rows}>{entry.history.map((item) => <li className={styles.row} key={item.dueOn}>
                <strong>{displayDate(item.dueOn)}</strong>
                <span>{item.state === "cancelled" ? "Cancelled" : (item.category === "income" ? "Received" : "Paid") +
                  (item.settledOn ? " " + displayDate(item.settledOn) : "")}</span><span>{money(item.amountPaise)}</span>
              </li>)}</ul></section>}
          </div>
        </details>;
      })}
      <div className={styles.actions}>
        {after && <Link className="secondary" href={href}>First page</Link>}
        {entries.nextCursor && <Link className="secondary" href={href + "&after=" + entries.nextCursor}>Next page</Link>}
      </div>
    </section>
  </div>;
}

async function History({ endpoint, days, after, selected, canManage, report }: {
  endpoint: string; days: Horizon; after?: string; selected?: string; canManage: boolean; report: Report;
}) {
  const [history, snapshot] = await Promise.all([
    get<List<Snapshot>>(endpoint + "/snapshots" + (after ? "?after=" + after : "")),
    selected ? get<{ id: string; createdAt: string; report: Report }>(endpoint + "/snapshots/" + selected) : undefined,
  ]);
  const href = path + "?tab=history&days=" + days;
  return <div className={styles.stack}>
    <section className={`surface ${styles.card} ${styles.stack}`}><div className={styles.header}><h2>Saved forecasts</h2>
      {canManage && <SaveSnapshot endpoint={endpoint} report={report} />}</div>
      {!history.items.length && <p className="text-muted">Save a forecast to compare it with later changes.</p>}
      <ul className={styles.rows}>{history.items.map((item) => <li className={styles.row} key={item.id}>
        <Link className={styles.link} aria-current={selected === item.id ? "true" : undefined}
          href={href + (after ? "&after=" + after : "") + "&snapshot=" + item.id + "#saved-forecast"}>
          {timestamp(item.createdAt)}</Link>
        <span>{item.days}-day forecast</span><strong>{money(item.closingPaise)}</strong></li>)}</ul>
      <div className={styles.actions}>
        {after && <Link className="secondary" href={href}>First page</Link>}
        {history.nextCursor && <Link className="secondary" href={href + "&after=" + history.nextCursor}>Older snapshots</Link>}
      </div>
    </section>
    {snapshot && <div className={styles.stack} id="saved-forecast">
      <h2 className={styles.title}>Snapshot saved {timestamp(snapshot.createdAt)}</h2>
      <ForecastView report={snapshot.report} />
      <AssumptionSummary report={snapshot.report} />
    </div>}
  </div>;
}

export default async function CashFlowPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ activeId, canManage }, search] = await Promise.all([workspaceAccess("settings"), searchParams]);
  if (!activeId) return <section className={styles.page}><h1 className="workspace-title">Cash Flow</h1>
    <p>Select an organization to open Cash Flow.</p></section>;
  const endpoint = cashApi(activeId);
  const days = daysOptions.find((option) => String(option) === search.days) ?? 30;
  const tab = typeof search.tab === "string" && Object.hasOwn(tabs, search.tab) ? search.tab as keyof typeof tabs : "forecast";
  const after = typeof search.after === "string" && uuid.test(search.after) ? search.after : undefined;
  const snapshot = typeof search.snapshot === "string" && uuid.test(search.snapshot) ? search.snapshot : undefined;
  const report = await get<Report>(endpoint + "?days=" + days);
  return <section className={styles.page}>
    <header className={styles.header}><div><h1 className="workspace-title">Cash Flow</h1>
      <p className="workspace-subtitle">Plan around expected customer receipts and upcoming business expenses.</p></div>
      {canManage && tab === "forecast" && <div className={styles.actions}>
        {report.openingPaise === null && <Link className="primary" href="#confirm-balance">Set opening balance</Link>}
        <SaveSnapshot endpoint={endpoint} report={report} />
      </div>}
    </header>
    <nav className={styles.actions} aria-label="Cash Flow views">{Object.entries(tabs).map(([key, label]) => <Link
      className={tab === key ? "primary" : "secondary"} aria-current={tab === key ? "page" : undefined} key={key}
      href={path + "?tab=" + key + "&days=" + days}>{label}</Link>)}</nav>
    <nav className={styles.actions} aria-label="Forecast period">{daysOptions.map((option) => <Link
      className={option === days ? "primary" : "secondary"} aria-current={option === days ? "page" : undefined} key={option}
      href={path + "?tab=" + tab + "&days=" + option}>{option} days</Link>)}</nav>
    <p className={styles.notice}>Forecasts are estimates. Actual receipt dates, expenses, and available cash may vary.</p>
    {tab === "forecast" && <>
      <ForecastView key={activeId + ":" + days} report={report} />
      <AssumptionSummary report={report} />
      <CashExplanation key={activeId + ":" + days + ":" + report.settingsVersion} endpoint={endpoint} report={report} canManage={canManage} />
      {canManage && <><CashSettingsForms key={activeId} endpoint={endpoint} report={report} />
        <ExpectedDateEditor key={activeId} endpoint={endpoint} report={report} /></>}
    </>}
    {tab === "entries" && <EntryDirectory endpoint={endpoint} report={report} canManage={canManage} after={after} />}
    {tab === "simulator" && <WhatIf key={activeId + ":" + days} endpoint={endpoint} report={report} />}
    {tab === "history" && <History endpoint={endpoint} report={report} days={days} after={after} selected={snapshot} canManage={canManage} />}
  </section>;
}
