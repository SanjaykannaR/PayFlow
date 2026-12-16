"use client";

import { useEffect, useState } from "react";
import { displayDate, rupees, type Page } from "../invoices/receivables";
import { api, statuses, type BankRow, type Dashboard, type Detail, type Status } from "./reconciliation-data";
import { MatchReview } from "./match-review";
import { StatementImport } from "./statement-import";
import styles from "./reconciliation.module.css";

function Metrics({ dashboard }: { dashboard: Dashboard }) {
  const metrics = [
    ["Imported transactions", dashboard.imported], ["Matched transactions", dashboard.matched], ["Unmatched transactions", dashboard.unmatched],
    ["Suggested matches", dashboard.suggested], ["Duplicate transactions", dashboard.duplicates],
    ["Excluded transactions", dashboard.excluded], ["Unreconciled amount", rupees(dashboard.unreconciledPaise)],
  ] as const;
  return <dl className={styles.kpis}>{metrics.map(([label, value]) => <div key={label} className={`surface ${styles.card}`}>
    <dt>{label}</dt><dd><strong>{typeof value === "number" ? value.toLocaleString("en-IN") : value}</strong></dd>
  </div>)}</dl>;
}

export function ReconciliationWorkspace({ prefix, canManage, canReverse, initialSelection }: { prefix: string; canManage: boolean; canReverse: boolean; initialSelection: string }) {
  const [dashboard, setDashboard] = useState<Dashboard>();
  const [transactions, setTransactions] = useState<Page<BankRow>>();
  const [selection, select] = useState(initialSelection);
  const [detail, setDetail] = useState<Detail>();
  const [filter, setFilter] = useState<{ status: Status | ""; q: string; after: string }>({ status: "", q: "", after: "" });
  const [refresh, setRefresh] = useState(0);
  const [dashboardError, setDashboardError] = useState("");
  const [listError, setListError] = useState("");
  const [detailError, setDetailError] = useState("");

  useEffect(() => {
    const abort = new AbortController();
    api<Dashboard>(prefix + "/dashboard", { signal: abort.signal })
      .then((result) => { setDashboard(result); setDashboardError(""); })
      .catch((cause: Error) => { if (!abort.signal.aborted) setDashboardError(cause.message); });
    return () => abort.abort();
  }, [prefix, refresh]);

  useEffect(() => {
    const abort = new AbortController();
    const query = new URLSearchParams({ limit: "20" });
    for (const [key, value] of Object.entries(filter)) if (value) query.set(key, value);
    api<Page<BankRow>>(prefix + "/transactions?" + query, { signal: abort.signal })
      .then((result) => { setTransactions(result); setListError(""); })
      .catch((cause: Error) => { if (!abort.signal.aborted) setListError(cause.message); });
    return () => abort.abort();
  }, [prefix, filter, refresh]);

  useEffect(() => {
    if (!selection) return;
    const abort = new AbortController();
    api<Detail>(prefix + "/transactions/" + selection, { signal: abort.signal })
      .then((result) => { setDetail(result); setDetailError(""); })
      .catch((cause: Error) => { if (!abort.signal.aborted) setDetailError(cause.message); });
    return () => abort.abort();
  }, [prefix, selection, refresh]);

  function review(id: string) {
    if (id === selection) return;
    setDetail(undefined);
    setDetailError("");
    select(id);
  }

  return <div className={styles.page}>
    {dashboard && <Metrics dashboard={dashboard} />}
    {!dashboard && !dashboardError && <p role="status">Loading reconciliation totals…</p>}
    {dashboardError && <p role="alert">{dashboardError}</p>}
    {canManage && <StatementImport prefix={prefix} onImport={() => setRefresh((current) => current + 1)} />}
    <div className={styles.split}>
      <section className={`surface ${styles.card} ${styles.stack}`} aria-label="Bank transactions">
        <div className={styles.heading}><h2>Bank transactions</h2>
          <button type="button" className="secondary" onClick={() => setRefresh((current) => current + 1)}>Refresh</button></div>
        <form className={styles.fields} onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          setTransactions(undefined);
          setFilter({ status: String(form.get("status")) as Status | "", q: String(form.get("q")).trim(), after: "" });
        }}>
          <label>Search transactions<input name="q" type="search" maxLength={160} placeholder="Source, reference or description" /></label>
          <label>Status<select name="status" defaultValue=""><option value="">All statuses</option>
            {Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <button className="secondary">Filter transactions</button>
        </form>
        {listError && <p role="alert">{listError}</p>}
        {!transactions && !listError && <p role="status">Loading transactions…</p>}
        {transactions?.items.length === 0 && <p>No bank transactions match these filters.</p>}
        {transactions && <ul className={styles.bankList}>{transactions.items.map((item) => <li key={item.id}>
          <button className={styles.transaction} type="button" onClick={() => review(item.id)} aria-pressed={item.id === selection}>
            <span><b>{item.reference || item.description || item.source}</b><small>{displayDate(item.postedOn)} · {item.source}</small></span>
            <span><strong>{rupees(item.amountPaise)}</strong><small>{statuses[item.status]}</small></span>
          </button>
        </li>)}</ul>}
        <div className={styles.actions}>
          {filter.after && <button type="button" className="secondary" onClick={() => {
            setTransactions(undefined); setFilter({ ...filter, after: "" });
          }}>First page</button>}
          {transactions?.nextCursor && <button type="button" className="secondary" onClick={() => {
            setTransactions(undefined); setFilter({ ...filter, after: transactions.nextCursor ?? "" });
          }}>Next page</button>}
        </div>
      </section>
      {!selection && <p className={`surface ${styles.card}`}>Select a bank transaction to review its matches and history.</p>}
      {selection && !detail && !detailError && <p className={`surface ${styles.card}`} role="status">Loading transaction…</p>}
      {detailError && <p role="alert">{detailError}</p>}
      {detail?.id === selection && <MatchReview key={detail.id + ":" + (detail.history[0]?.sequence ?? 0)}
        bank={detail} endpoint={prefix + "/transactions/" + selection} canManage={canManage} canReverse={canReverse} onSelect={review}
        onChange={(updated) => { setDetail((current) => current?.id === updated.id ? updated : current);
          setRefresh((current) => current + 1); }} />}
    </div>
  </div>;
}
