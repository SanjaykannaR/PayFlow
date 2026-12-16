import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { ReactNode } from "react";
import { backendQuery } from "../../../auth-server";
import { displayDate, rupees } from "../../invoices/receivables";
import { workspaceAccess } from "../../workspace-server";
import { RiskControls } from "../risk-controls";
import { factorLabels, labels, riskPath, riskTime, type Advice, type Assessment, type Detail, type Factor, type Result } from "../risk-data";
import styles from "../risk.module.css";

const percent = (basisPoints: number) => (basisPoints / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 }) + "%";
const readable = (status: string) => status.replaceAll("_", " ");

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <section aria-label={title} className={`surface ${styles.card} ${styles.stack}`}><h2>{title}</h2>{children}</section>;
}

function Breakdown({ factors }: { factors: Factor[] }) {
  return <dl>{factors.map((factor) => <div className={styles.factor} key={factor.id}>
    <div className={styles.heading}><dt><strong>{factorLabels[factor.id]}</strong> · {factor.weight}% weight</dt>
      <dd>{factor.normalizedBps === null ? "Unavailable" : <>{percent(factor.normalizedBps)} normalized · {factor.contributionHundredths! / 100} points</>}</dd>
    </div>
    {factor.normalizedBps !== null && <meter aria-label={factorLabels[factor.id]} min={0} max={10_000} value={factor.normalizedBps} />}
    <dd className="text-muted">{factor.reason}</dd>
  </div>)}</dl>;
}

function scoreText(result: Result) {
  return result.score === null ? "Possible score " + result.minimum + "–" + result.maximum + "/100" : result.score + "/100";
}

function ActionsList({ actions }: { actions: Advice[] }) {
  return <ul className={styles.list}>{actions.map((option) => <li key={option.factor}>
    <strong>{factorLabels[option.factor]}</strong><p>{option.explanation}</p><p>{option.action}</p>
  </li>)}</ul>;
}

export default async function RiskDetailPage({ params, searchParams }: {
  params: Promise<{ customerId: string }>; searchParams: Promise<{ before?: string; invoice?: string; assessment?: string }>;
}) {
  const [{ activeId, canManage }, { customerId }, search] = await Promise.all([workspaceAccess("settings"), params, searchParams]);
  if (!activeId) redirect(riskPath);
  if (!/^[0-9a-f-]{36}$/i.test(customerId)) notFound();
  const endpoint = "/api/v1/orgs/" + activeId + "/risk/customers/" + customerId;
  const before = typeof search.before === "string" ? search.before : undefined;
  const historicalId = typeof search.assessment === "string" && /^[0-9a-f-]{36}$/i.test(search.assessment) ? search.assessment : null;
  const [response, historicalResponse] = await Promise.all([
    backendQuery(endpoint + (before ? "?before=" + encodeURIComponent(before) : "")),
    historicalId ? backendQuery(endpoint + "/assessments/" + historicalId) : null,
  ]);
  if (response.status === 401) redirect("/sign-in");
  if (response.status === 400 || response.status === 404) notFound();
  if (!response.ok) throw new Error("Could not load the risk assessment");
  const { customer, assessment, records, recommendedActions, agent, timeline, pending }: Detail = await response.json();
  const historical: Assessment | null = historicalResponse?.ok ? await historicalResponse.json() : null;
  const profile = "/workspace/customers/" + customerId;
  const scoredInvoices = new Map(assessment?.invoiceResults.map((invoice) => [invoice.id, invoice]));
  const selectedInvoice = typeof search.invoice === "string" ? scoredInvoices.get(search.invoice) : undefined;

  return <section className={styles.page}>
    <div className={styles.actions}>
      <Link className="secondary" href={riskPath}>Back to Risk Intelligence</Link>
      <Link className="secondary" href={profile}>Customer profile</Link>
    </div>
    <h1 className="workspace-title">{customer.name}</h1>
    <Panel title="Overall risk assessment">
      {assessment ? <>
        <div className={styles.heading}><strong className={styles.value}>{scoreText(assessment.result)}</strong>
          <span className={styles.tag} data-category={assessment.category}>{labels[assessment.category]}</span></div>
        <p>{riskTime(assessment.calculatedAt)} · Rule {assessment.version} · Threshold revision {assessment.thresholdRevision}</p>
        <p className="text-muted">Medium from {assessment.mediumFrom} · High from {assessment.highFrom}</p>
      </> : <p>Pending assessment. The next scheduled assessment will review this customer.</p>}
      {pending && assessment && <p role="status">A reassessment is queued.</p>}
      {canManage && <RiskControls endpoint={endpoint} assessmentId={assessment?.id} explainEnabled={agent.enabled}
        archived={Boolean(customer.archivedAt)} />}
    </Panel>
    {selectedInvoice && <Panel title="Selected invoice risk">
      <p><Link className={styles.link} href={"/workspace/invoices?invoice=" + selectedInvoice.id}>Open invoice</Link>
        {" · "}{labels[selectedInvoice.category]} · {scoreText(selectedInvoice)}</p>
      <Breakdown factors={selectedInvoice.factors} />
    </Panel>}
    {historical && <Panel title="Saved risk assessment">
      <p>{riskTime(historical.calculatedAt)} · {labels[historical.category]} · {scoreText(historical.result)}</p>
      <p>Rule {historical.version} · Threshold revision {historical.thresholdRevision} · Medium from {historical.mediumFrom} · High from {historical.highFrom}</p>
      <Breakdown factors={historical.result.factors} />
    </Panel>}
    {historicalId && !historical && <p role="alert">This saved assessment is unavailable.</p>}
    {assessment && <>
      <Panel title="Risk factor contributions"><Breakdown factors={assessment.result.factors} /></Panel>
      <div className={styles.panels}>
        <Panel title="Recommended collection actions"><ActionsList actions={recommendedActions} /></Panel>
        <Panel title="AI explanation">
          {agent.report ? <><p>{riskTime(agent.report.generatedAt)}</p><ActionsList actions={agent.report.suggestions} /></>
            : agent.enabled ? <p>An owner or admin can request an explanation for this saved assessment.</p>
            : <p>AI explanations are unavailable. Review the factor contributions and recommended actions above.</p>}
        </Panel>
      </div>
    </>}
    <div className={styles.panels}>
      <Panel title="Historical payment behavior">
        {assessment && <p>{assessment.behavior.late} late out of {assessment.behavior.settled} fully cash-settled invoices at assessment time.</p>}
        {records.payments.length ? <ul className={styles.list}>{records.payments.map((item) => <li key={item.id}>
          <Link className={styles.link} href={"/workspace/invoices?invoice=" + item.id}>{item.number}</Link>
          {" · "}{rupees(item.totalPaise)}{" · "}{item.settledOn > item.dueDate ? "Paid late" : "Paid on time"}
          <p>Due {displayDate(item.dueDate)} · Settled {displayDate(item.settledOn)}</p>
        </li>)}</ul> : <p>No fully cash-settled invoices.</p>}
        <Link className={styles.link} href={profile + "?tab=payment-behavior"}>View payment behavior in Customer 360</Link>
      </Panel>
      <Panel title="Outstanding invoices">
        {records.invoices.length ? <ul className={styles.list}>{records.invoices.map((invoice) => {
          const score = scoredInvoices.get(invoice.id);
          return <li key={invoice.id} id={invoice.id}>
            <div className={styles.heading}><Link className={styles.link} href={"/workspace/invoices?invoice=" + invoice.id}>{invoice.number}</Link>
              <strong>{rupees(invoice.balancePaise)}</strong></div>
            <p>Due {displayDate(invoice.dueDate)}{score ? " · " + labels[score.category] + " · " + scoreText(score) : ""}</p>
            {score && <details><summary className="cursor-pointer">Invoice risk breakdown</summary><Breakdown factors={score.factors} /></details>}
          </li>;
        })}</ul> : <p>No outstanding invoices.</p>}
        <Link className={styles.link} href={profile + "?tab=invoices"}>View all customer invoices</Link>
      </Panel>
      <Panel title="Payment promises">
        {records.promises.length ? <ul className={styles.list}>{records.promises.map((promise) => <li key={promise.id}>
          <strong>{rupees(promise.amountPaise)}</strong> · Due {displayDate(promise.dueDate)} · {readable(promise.status)}
          {promise.resolvedOn && <p>Outcome recorded {displayDate(promise.resolvedOn)}</p>}
        </li>)}</ul> : <p>No payment promises.</p>}
        <Link className={styles.link} href={profile + "?tab=payment-promises"}>View all payment promises</Link>
      </Panel>
      <Panel title="Dispute history">
        {records.disputes.length ? <ul className={styles.list}>{records.disputes.map((dispute) => <li key={dispute.id}>
          <Link className={styles.link} href={"/workspace/invoices?invoice=" + dispute.invoiceId + "&dispute=" + dispute.id}>{dispute.number}</Link>
          {" · "}{readable(dispute.status)}<p>{dispute.reason}</p>
          <ol className={styles.list}>{dispute.history.map((event, index) => <li key={index}>
            {readable(event.status)} · {riskTime(event.date)}{event.note && <p>{event.note}</p>}
          </li>)}</ol>
        </li>)}</ul> : <p>No invoice disputes.</p>}
        <Link className={styles.link} href={profile + "?tab=disputes"}>View all disputes</Link>
      </Panel>
    </div>
    <Panel title="Risk assessment timeline">
      {timeline.items.length ? <ol className={styles.stack}>{timeline.items.map((item) => <li className={styles.chartRow} key={item.id}>
        <Link className={styles.link} href={riskPath + "/" + customerId + "?assessment=" + item.id + (before ? "&before=" + encodeURIComponent(before) : "")}>
          <time dateTime={item.calculatedAt}>{riskTime(item.calculatedAt)}</time>
        </Link>
        <div className={styles.chartTrack} aria-hidden="true"><span className={styles.segment} data-category={item.category}
          style={{ width: (item.score ?? 0) + "%" }} /></div>
        <span className={styles.tag} data-category={item.category}>{labels[item.category]}{item.score === null ? "" : " · " + item.score}
          {" · Revision "}{item.thresholdRevision}</span>
      </li>)}</ol> : <p>No saved assessments.</p>}
      <nav className={styles.actions} aria-label="Assessment history">
        {before && <Link className="secondary" href={riskPath + "/" + customerId}>Latest assessments</Link>}
        {timeline.nextCursor && <Link className="secondary" href={riskPath + "/" + customerId + "?before=" + timeline.nextCursor}>Older assessments</Link>}
      </nav>
    </Panel>
  </section>;
}
