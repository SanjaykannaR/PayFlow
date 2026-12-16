import Link from "next/link";
import { backendQuery } from "../../auth-server";
import { workspaceAccess } from "../workspace-server";
import { ConfigurationControls, PrintReport } from "./report-controls";
import { display, reportTitles, type Report, type Saved } from "./report-data";
import styles from "./reports.module.css";

type Search = Record<string, string | string[] | undefined>;
export default async function ReportsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const search = await searchParams;
  const { activeId, canManage } = await workspaceAccess("reports");
  const canReadActivity = (await workspaceAccess("agents")).canManage;
  const canReadWorkflows = (await workspaceAccess("workflows")).canManage;
  if (!activeId) return <p>Select an organization to view reports.</p>;
  const kind = typeof search.kind === "string" && Object.hasOwn(reportTitles,search.kind) ? search.kind as keyof typeof reportTitles : "aging";
  if ((kind === "activity" && !canReadActivity) || (kind === "workflows" && !canReadWorkflows)) return <p>Operational report permission is required.</p>;
  const query = new URLSearchParams();
  for (const key of ["from","to","customer","status","risk","page"]) if (typeof search[key] === "string" && search[key]) query.set(key, search[key]);
  const endpoint = "/api/v1/orgs/"+activeId+"/reports";
  const response = await backendQuery(endpoint+"/"+kind+"?"+query);
  const configResponse = await backendQuery(endpoint+"/configurations");
  if (!response.ok) {
    const error = await response.json().catch(()=>null);
    return <section className={styles.workspace}><h1 className="workspace-title">Reports</h1>
      <p role="alert">{error?.message ?? "Reports are unavailable. Please try again."}</p><Link className="secondary" href="/workspace/reports">Reset filters</Link></section>;
  }
  let report: Report = await response.json();
  const saved: Saved[] = configResponse.ok ? await configResponse.json() : [];
  const snapshot = saved.find(item => item.id === search.saved)?.summary;
  const historical = snapshot && "metrics" in snapshot ? snapshot : null;
  if (historical) report = historical;
  query.delete("page");
  const saveFilters = Object.fromEntries(query);
  const exportQuery = new URLSearchParams({...saveFilters,kind});
  const href = (page: number) => "/workspace/reports?"+new URLSearchParams({...saveFilters,kind,page:String(page)});
  const customerSearch = typeof search.customerSearch === "string" ? search.customerSearch.slice(0,100) : "";
  const customersResponse = await backendQuery("/api/v1/orgs/"+activeId+"/customers?limit=100&q="+encodeURIComponent(customerSearch));
  const customers: {id:string;name:string}[] = customersResponse.ok ? (await customersResponse.json()).items : [];
  const chart = (data: Report["chart"],unit: string) => {
    const maximum = Math.max(1,...data.map(row=>Math.abs(Number(row.value))));
    return <div className={styles.chart}>{data.length ? data.map(row=><div key={row.label} className={styles.bar}>
      <span>{row.label}</span><div className={styles.track}><div className={styles.fill} style={{width:Math.abs(Number(row.value))/maximum*100+"%"}} /></div>
      <span>{display(row.value,unit)}</span></div>) : <p className="text-muted">No matching records for this period.</p>}</div>;
  };
  return <section className={styles.workspace}>
    <div className={styles.heading}><div><p className="text-muted">{report.organization}</p><h1 className="workspace-title">Reports & analytics</h1>
      <p className="workspace-subtitle">{report.title} · {report.period.from} through {report.period.to}</p></div>
      <div className={"flex flex-wrap gap-2 "+styles.noprint}>{!historical && <>
        <a className="secondary" href={"/workspace/reports/export?"+exportQuery+"&format=csv"}>CSV export</a>
        <a className="primary" href={"/workspace/reports/export?"+exportQuery+"&format=pdf"}>PDF report</a></>}
        <PrintReport /></div></div>
    <form className={"surface "+styles.card+" "+styles.filters+" "+styles.noprint}>
      <label>Report<select name="kind" defaultValue={kind}>{Object.entries(reportTitles).filter(([key])=>key==="activity"?canReadActivity:key==="workflows"?canReadWorkflows:true)
        .map(([key,title])=><option key={key} value={key}>{title}</option>)}</select></label>
      <label>From<input type="date" name="from" required defaultValue={report.period.from} /></label>
      <label>Through<input type="date" name="to" required defaultValue={report.period.to} /></label>
      <label>Find customer<input name="customerSearch" defaultValue={customerSearch} placeholder="Search customer names" maxLength={100} /></label>
      <label>Customer<select name="customer" defaultValue={saveFilters.customer ?? ""}><option value="">All customers</option>
        {saveFilters.customer && !customers.some(c=>c.id===saveFilters.customer) && <option value={saveFilters.customer}>Selected customer</option>}
        {customers.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      <label>Closing invoice status<select name="status" defaultValue={saveFilters.status ?? ""}><option value="">All statuses</option>
        {["open","partial","settled","cancelled","written_off"].map(s=><option key={s}>{s}</option>)}</select></label>
      <label>Customer risk<select name="risk" defaultValue={saveFilters.risk ?? ""}><option value="">All categories</option>
        {["low","medium","high","insufficient","unassessed"].map(s=><option key={s}>{s}</option>)}</select></label>
      <button className="primary">Apply filters</button>
    </form>
    {historical && <p>Saved internal report generated {report.generatedAt}. <Link href="/workspace/reports">Return to live reports</Link></p>}
    <div className={styles.metrics}>{Object.entries(report.definitions).map(([key,[name,unit]])=><div key={key} className={styles.metric}>
      <span>{name}</span><strong>{display(report.metrics[key],unit)}</strong><small>Previous · {display(report.previous[key],unit)}</small></div>)}</div>
    <p className={styles.notes}>Compared with {report.previousPeriod.from} through {report.previousPeriod.to}. Generated {report.generatedAt}.</p>
    {report.notes?.map(note=><p className={styles.notes} key={note}>{note}</p>)}
    <section className={"surface "+styles.card}><h2>Report distribution</h2>{chart(report.chart,report.chartUnit)}
      <details className="mt-4"><summary>Previous period distribution · {report.previousTotal} records</summary>{chart(report.previousChart,report.chartUnit)}</details></section>
    {!!report.recoveryTrend.length && <section className={"surface "+styles.card}><h2>Payment recovery trend</h2>{chart(report.recoveryTrend,"paise")}</section>}
    <section className={"surface "+styles.card}><h2>Underlying records · {report.total}</h2>
      <div className={styles.table}><table><thead><tr><th>Date</th><th>Record</th><th>Customer</th><th>Detail</th><th>Value</th></tr></thead>
        <tbody>{report.items.map((row,i)=><tr key={i}><td>{row.date}</td><td><Link href={row.href}>{row.label}</Link></td><td>{row.customer}</td><td>{row.detail}</td><td>{display(row.value,report.unit)}</td></tr>)}</tbody></table></div>
      {!report.items.length && <p className="py-6 text-muted">No matching records. Try a different period or filter.</p>}
      <div className={"flex gap-3 mt-4 "+styles.noprint}>{!historical && <>
        {report.page>1 && <Link className="secondary" href={href(report.page-1)}>Previous page</Link>}
        {report.page*25<report.total && <Link className="secondary" href={href(report.page+1)}>Next page</Link>}</>}
        <span>Page {report.page} · 25 records per page</span></div>
    </section>
    <details className={"surface "+styles.card}><summary>Metric calculations and limitations</summary><div className={styles.notes}>
      {Object.entries(report.definitions).map(([key,[name,unit,formula]])=><p className="my-3" key={key}><strong>{name} ({unit})</strong> · {formula}</p>)}
      <p>Rates and day averages round half up to two decimals. Empty denominators show Unavailable. Risk uses the latest recorded assessment available at closing. Operational outcomes reflect the latest recorded state.</p></div></details>
    {canManage && <section className={"surface "+styles.card+" "+styles.noprint}><ConfigurationControls endpoint={endpoint+"/configurations"} kind={kind} filters={saveFilters} saved={saved} /></section>}
  </section>;
}

