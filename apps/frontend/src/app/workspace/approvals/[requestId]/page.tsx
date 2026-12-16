import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { backendQuery } from "../../../auth-server";
import { rupees } from "../../invoices/receivables";
import { ReconcileDelivery } from "../../invoices/reminder-review";
import { workspaceAccess } from "../../workspace-server";
import { ApprovalControls } from "../approval-controls";
import { approvalPath, approvalTime, readable, statuses, types, type ApprovalDetail } from "../approval-data";
import styles from "../approvals.module.css";

const historyLabels: Record<string, string> = {
  requested: "Requested", approve: "Approved", edit_approve: "Edited and approved",
  request_changes: "Changes requested", resubmit: "Resubmitted", reassign: "Reassigned",
  reject: "Rejected", cancel: "Cancelled", expire: "Expired", approved: "Queued",
  executing: "Execution started", executed: "Execution completed", failed: "Execution failed",
};

export default async function ApprovalDetailPage({ params }: { params: Promise<{ requestId: string }> }) {
  const [{ activeId, canManage }, { requestId }] = await Promise.all([workspaceAccess("approvals"), params]);
  if (!activeId || !canManage || !/^[a-f0-9-]{36}$/i.test(requestId)) notFound();
  const prefix = "/api/v1/orgs/" + activeId;
  const endpoint = prefix + "/approval-requests/" + requestId;
  const [response, people] = await Promise.all([backendQuery(endpoint), backendQuery(prefix + "/approval-requests/approvers")]);
  if (response.status === 401) redirect("/sign-in");
  if (response.status === 400 || response.status === 404) notFound();
  if (!response.ok) return <p role="alert">This approval request could not be loaded.</p>;
  const request: ApprovalDetail & { deliveryId: string | null } = await response.json();
  const approvers: { id: string; name: string }[] = people.ok ? await people.json() : [];
  const { payload, evidence } = request;
  const action = {
    reminder: "Send the reviewed reminder email",
    formal_communication: "Send the reviewed formal collection email",
    reconciliation: payload.operation === "unmatch" ? "Unmatch the bank transaction and restore invoice balances" : "Confirm the proposed bank transaction match",
    payment_reversal: "Reverse the receipt and restore the allocated invoice balances",
    dispute_escalation: "Escalate the dispute for internal review",
    workflow: "Pause ordinary collection reminders for this customer",
  }[request.type];
  const invoices = evidence.invoices ?? evidence.payment?.invoices ?? (evidence.invoice ? [evidence.invoice] : []);

  return <section className={styles.page}>
    <Link className="secondary w-fit" href={approvalPath}>Back to Approval Center</Link>
    <header className={styles.actions}><h1 className="workspace-title">{types[request.type]}</h1>
      <span className="status-tag">{statuses[request.status]}</span>{request.priority && request.status === "pending" && <span>High priority</span>}
    </header>
    <dl className={`surface ${styles.card} ${styles.details}`}>
      {Object.entries({
        Customer: request.customerId ? <Link href={"/workspace/customers/" + request.customerId}>{evidence.customer?.name ?? "Open customer"}</Link> : "Unavailable",
        Invoice: request.invoiceId ? <Link href={"/workspace/invoices?invoice=" + request.invoiceId}>{invoices[0]?.number ?? "Open invoice"}</Link> : invoices.length ? "Multiple invoices" : "No linked invoice",
        Amount: request.amountPaise === null ? "Unavailable" : rupees(request.amountPaise),
        Requested: <time dateTime={request.createdAt}>{approvalTime(request.createdAt)}</time>,
        "Requested by": request.requester ?? request.createdBy,
        "Assigned approver": request.assignee ?? "Unassigned",
        "Approved by": request.approver ?? request.approvedBy ?? "No approval recorded",
        Expires: <time dateTime={request.expiresAt}>{approvalTime(request.expiresAt)}</time>,
        "Action version": request.version,
        "Agent execution": request.agentRunId ? <Link href={"/workspace/ai-collection?tab=activity&run=" + request.agentRunId}>{request.agentRunId}</Link> : "No linked run",
      }).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
    <section className={`surface ${styles.card} ${styles.stack}`}>
      <h2>Proposed action</h2><p>{action}</p>
      {payload.reason && <p>{payload.reason}</p>}
      {payload.subject && <div className={styles.message}>
        <p><strong>To</strong> {payload.recipient}</p><p><strong>Subject</strong> {payload.subject}</p>
        <p className={styles.messageBody}>{payload.body}</p>
      </div>}
      {evidence.recommendedOn && <p>The agent recommends following up on {evidence.recommendedOn}.</p>}
      {evidence.suggestion && <p>Suggested match for {evidence.suggestion.label} · {evidence.suggestion.score}/100 confidence</p>}
      {request.type === "payment_reversal" && <Link className={styles.link} href={"/workspace/payments/" + request.resourceId}>View payment and uploaded evidence</Link>}
      {request.type === "reconciliation" && <Link className={styles.link} href={"/workspace/reconciliation?transaction=" + request.resourceId}>View bank transaction</Link>}
      {request.type === "dispute_escalation" && request.invoiceId && <Link className={styles.link}
        href={"/workspace/invoices?invoice=" + request.invoiceId + "&dispute=" + request.resourceId + "#disputes"}>View invoice disputes</Link>}
    </section>
    <div className={styles.split}>
      <section className={`surface ${styles.card} ${styles.stack}`}><h2>Supporting evidence</h2>
        {evidence.bank && <p>Bank posting {evidence.bank.date}{evidence.bank.reference && " · " + evidence.bank.reference}</p>}
        {evidence.dispute && <p>{evidence.dispute.reason} · {readable(evidence.dispute.status)}</p>}
        {evidence.suggestion && <ul className={styles.bullets}>{evidence.suggestion.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>}
        {invoices.length > 0 && <ul className={styles.stack}>{invoices.map((invoice) => <li key={invoice.id}>
          <Link className={styles.link} href={"/workspace/invoices?invoice=" + invoice.id}>{invoice.number ?? invoice.id}</Link>
          {invoice.balancePaise !== undefined && " · Balance " + rupees(invoice.balancePaise)}
          {invoice.allocatedPaise !== undefined && " · Allocated " + rupees(invoice.allocatedPaise)}
        </li>)}</ul>}
        {!invoices.length && !evidence.bank && !evidence.dispute && <p>The customer record supports this request.</p>}
      </section>
      <section className={`surface ${styles.card} ${styles.stack}`}><h2>Risk assessment at submission</h2>
        {evidence.risk ? <>
          <p className="capitalize">{readable(evidence.risk.category)}{evidence.risk.score !== null && " · " + evidence.risk.score + "/100"}</p>
          <p>{evidence.risk.version} · {approvalTime(evidence.risk.calculatedAt)}</p>
        </> : <p>No assessment was available at submission.</p>}
        {request.customerId && <Link className={styles.link} href={"/workspace/risk-intelligence/" + request.customerId}>View current customer risk</Link>}
      </section>
    </div>
    <ApprovalControls key={request.version + ":" + request.status} endpoint={endpoint} request={request} approvers={approvers} />
    <section className={`surface ${styles.card} ${styles.stack}`}><h2>Execution outcome</h2>
      <p>{request.outcome ?? (request.deliveryStatus ? "Email delivery " + readable(request.deliveryStatus) : "No execution outcome yet.")}</p>
      {request.deliveryStatus === "uncertain" && request.deliveryId && <ReconcileDelivery endpoint={prefix + "/reminder-deliveries/" + request.deliveryId} />}
    </section>
    <section className={`surface ${styles.card} ${styles.stack}`}><h2>Approval history</h2>
      <ol className={styles.timeline}>{request.history.map((event) => <li key={event.id}>
        <strong>{historyLabels[event.action] ?? readable(event.action)}</strong>
        <p>{event.actor ?? event.actorId} · Version {event.version} · <time dateTime={event.createdAt}>{approvalTime(event.createdAt)}</time></p>
        {event.note && <p>{event.note}</p>}
      </li>)}</ol>
    </section>
    <section className={`surface ${styles.card} ${styles.stack}`}><h2>Action versions</h2>
      {request.versions.map((version) => <details key={version.version}><summary className={styles.summary}>
        Version {version.version} · {approvalTime(version.createdAt)}
      </summary><div className={styles.message}><p>Recorded by {version.actorId}</p>
        {version.payload.subject && <p><strong>{version.payload.subject}</strong></p>}
        <p className={styles.messageBody}>{version.payload.body ?? version.payload.reason ?? action}</p>
      </div></details>)}
    </section>
  </section>;
}
