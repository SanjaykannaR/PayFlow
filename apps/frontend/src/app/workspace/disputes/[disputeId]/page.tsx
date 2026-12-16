import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { backendQuery } from "../../../auth-server";
import { workspaceAccess } from "../../workspace-server";
import { ActivityForm, CaseActions, CorrespondenceApproval, DisputeAssistant, EvidenceUpload } from "../dispute-controls";
import { apiPath, caseRef, categories, channels, displayDate, evidenceKinds, outcomes, path, priorities,
  rupees, stamp, statusActive, statuses, strategies, uuid, type CaseDetail } from "../dispute-data";
import { MsmeEscalation } from "../msme-escalation";
import styles from "../disputes.module.css";

const labels = { note: "Internal note", inbound: "Received communication", outbound: "Sent communication record", draft: "Correspondence draft" };
const dayInIndia = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" });
export default async function CasePage({ params, searchParams }: { params: Promise<{ disputeId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ activeId }, { disputeId }, search] = await Promise.all([workspaceAccess("invoices"), params, searchParams]);
  if (!activeId || !uuid.test(disputeId)) notFound();
  const endpoint = apiPath(activeId) + "/" + disputeId;
  const after = typeof search.after === "string" && uuid.test(search.after) ? search.after : undefined;
  const response = await backendQuery(endpoint + (after ? "?after=" + after : ""));
  if (response.status === 401) redirect("/sign-in");
  if (response.status === 403 || response.status === 404) notFound();
  if (!response.ok) throw new Error("Could not load the dispute case");
  const dispute: CaseDetail = await response.json();
  const invoice = dispute.invoice;
  const active = statusActive(dispute.status);
  const base = path + "/" + disputeId;
  const prefix = "/api/v1/orgs/" + activeId;
  const facts = [
    ["Disputed claim", dispute.amountPaise === null ? "Full balance" : rupees(dispute.amountPaise)],
    ["Disputed outstanding", active ? rupees(invoice.exposurePaise) : "Resolved or closed"],
    ["Assigned team member", invoice.assignedName ?? "Unassigned"],
    ["Priority", priorities[dispute.priority]],
    ["Opened", stamp(dispute.createdAt)],
  ];
  return <section className={styles.page}>
    <Link href={path} className={styles.link}>Back to disputes</Link>
    <header className={styles.header}><div><h1 className="workspace-title">{caseRef(dispute.caseNumber)}</h1>
      <p className="workspace-subtitle">{categories[dispute.category]} · {statuses[dispute.status]}</p></div>
      <div className={styles.actions}><Link className="secondary" href="#case-evidence">Evidence</Link>
        <Link className="secondary" href="#case-timeline">Timeline</Link><Link className="secondary" href="#msme-escalation">MSME escalation</Link></div>
    </header>
    {active && <p className={styles.notice}>Ordinary reminders are paused for this invoice. Case correspondence requires approval before manual use.</p>}
    <div className={styles.columns}>
      <section className={`surface ${styles.card} ${styles.stack}`}><h2>Case details</h2>
        <dl className={styles.details}>
          <div><dt>Invoice</dt><dd><Link className={styles.link} href={"/workspace/invoices?invoice=" + invoice.invoiceId}>{invoice.invoiceNumber}</Link></dd></div>
          <div><dt>Customer</dt><dd><Link className={styles.link} href={"/workspace/customers/" + invoice.customerId}>{invoice.customer}</Link></dd></div>
          {facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl>
        <h3>Dispute reason</h3><p className={styles.timelineText}>{dispute.reason}</p>
      </section>
      {dispute.canManage && !!dispute.allowedStatuses.length && <CaseActions key={dispute.version} endpoint={endpoint} dispute={dispute} />}
    </div>
    <section id="case-evidence" className={`surface ${styles.card} ${styles.stack}`}>
      <h2>Evidence documents</h2>
      {!(dispute.evidence.length + dispute.linkedDocuments.length + dispute.paymentDocuments.length) && <p>No evidence documents are attached.</p>}
      <ul className={styles.rows}>
        {dispute.evidence.map(({ id, name, kind, summary, size }) => <li key={id}>
          <a className={styles.link} href={endpoint + "/evidence/" + id}>{name}</a> · {evidenceKinds[kind]} · {Math.ceil(size / 1024)} KB
          {summary && <p className={styles.timelineText}>{summary}</p>}</li>)}
        {dispute.linkedDocuments.map(({ id, name }) => <li key={id}>
          <a className={styles.link} href={prefix + "/invoices/" + invoice.invoiceId + "/documents/" + id}>{name}</a> · Linked invoice document</li>)}
        {dispute.paymentDocuments.map(({ id, name, paymentId }) => <li key={id}>
          <a className={styles.link} href={prefix + "/payments/" + paymentId + "/evidence/" + id}>{name}</a> · Linked payment evidence</li>)}
      </ul>
      {dispute.canOperate && <EvidenceUpload endpoint={endpoint} />}
    </section>
    <DisputeAssistant key={dispute.version} endpoint={endpoint} dispute={dispute} active={active} />
    <section id="case-timeline" className={`surface ${styles.card} ${styles.stack}`}><h2>Communication timeline</h2>
      {dispute.canOperate && <ActivityForm endpoint={endpoint} />}
      {!dispute.activity.items.length && <p>No notes or communications are recorded.</p>}
      <ol className={styles.rows}>{dispute.activity.items.map((activity) => <li key={activity.id} className={styles.stack}>
        <div><strong>{labels[activity.kind]}</strong> · {stamp(activity.createdAt)}{activity.actor && " · " + activity.actor}
          {activity.channel && " · " + channels[activity.channel]}</div>
        {activity.strategy && <p>{strategies[activity.strategy]} · To {activity.recipient}</p>}
        {activity.subject && <p><strong>{activity.subject}</strong></p>}
        <p className={styles.timelineText}>{activity.body}</p>
        <CorrespondenceApproval endpoint={endpoint} activity={activity} version={dispute.version} canManage={dispute.canManage && active} />
      </li>)}</ol>
      <div className={styles.actions}>
        {after && <Link className="secondary" href={base + "#case-timeline"}>Latest records</Link>}
        {dispute.activity.nextCursor && <Link className="secondary" href={base + "?after=" + dispute.activity.nextCursor + "#case-timeline"}>Older records</Link>}
      </div>
    </section>
    <section className={`surface ${styles.card} ${styles.stack}`}><h2>Resolution history</h2>
      {dispute.resolution && <div className={styles.notice}>
        <strong>{outcomes[dispute.resolution.outcome]}</strong> · {stamp(dispute.resolution.createdAt)}
        <p>{dispute.resolution.note}</p>
        {dispute.resolution.agreedPaise !== null && <p>Agreed principal {rupees(dispute.resolution.agreedPaise)}
          {dispute.resolution.dueOn && " · Agreed payment date " + displayDate(dispute.resolution.dueOn)}</p>}
        <p>Use the invoice and payment records to verify actual ledger adjustments or receipts.</p>
      </div>}
      <ol className={styles.rows}>{dispute.history.map(({ sequence, fromStatus, toStatus, createdAt, note }) => <li key={sequence}>
        <strong>{fromStatus ? statuses[fromStatus] + " → " : ""}{statuses[toStatus]}</strong> · {stamp(createdAt)}
        {note && <p className={styles.timelineText}>{note}</p>}
      </li>)}</ol>
    </section>
    <MsmeEscalation dispute={dispute} today={dayInIndia.format(new Date())} />
  </section>;
}
