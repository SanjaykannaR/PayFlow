import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { backendQuery } from "../../../auth-server";
import { displayDate, rupees } from "../../invoices/receivables";
import { workspaceAccess } from "../../workspace-server";
import { paymentMethods, paymentPath, paymentStatuses, type PaymentDetail } from "../payment-data";
import { EvidenceForm, PaymentForms, ReverseForm } from "../payment-forms";
import styles from "../payments.module.css";

export default async function PaymentPage({ params }: { params: Promise<{ paymentId: string }> }) {
  const [{ activeId, canManage }, { paymentId }] = await Promise.all([workspaceAccess("payments"), params]);
  const canReverse = (await workspaceAccess("reversals")).canManage;
  if (!activeId) redirect(paymentPath);
  if (!/^[0-9a-f-]{36}$/i.test(paymentId)) notFound();
  const prefix = "/api/v1/orgs/" + activeId + "/payments";
  const endpoint = prefix + "/" + paymentId;
  const response = await backendQuery(endpoint);
  if (response.status === 401) redirect("/sign-in");
  if (response.status === 400 || response.status === 404) notFound();
  if (!response.ok) throw new Error("Could not load the payment");
  const payment: PaymentDetail = await response.json();
  return <section className={styles.page}>
    <Link className="secondary w-fit" href={paymentPath}>Back to payments</Link>
    <div className={styles.heading}><h1 className="workspace-title">Payment details</h1>
      <a className="secondary" href={endpoint + "/receipt"}>Download receipt</a></div>
    <dl className={`surface ${styles.card} ${styles.details}`}>
      {Object.entries({ "Payment ID": payment.id, Customer: <Link href={"/workspace/customers/" + payment.customerId}>{payment.customer}</Link>,
        "Payment date": displayDate(payment.receivedOn), Amount: rupees(payment.amountPaise), Method: paymentMethods[payment.method],
        "Transaction reference": payment.transactionReference ?? "—", Status: paymentStatuses[payment.status],
        "Applied to invoices": rupees(payment.appliedPaise), "Available credit": rupees(payment.unallocatedPaise),
        "Recorded by": payment.recordedBy ?? payment.recordedById ?? "—",
      }).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
    {payment.reversal && <section className={`surface ${styles.card}`}><h2>Reversal</h2>
      <p>{payment.reversal.reason}</p>
      <p className="text-muted">{displayDate(payment.reversal.createdAt.slice(0, 10))} · {payment.reversal.actor ?? payment.reversal.actorId}</p>
    </section>}
    <section className={`surface ${styles.card}`}><h2>{payment.reversal ? "Original allocations" : "Invoice allocations"}</h2>
      {payment.allocations.length ? <ul className={styles.fileList}>{payment.allocations.map((item, index) =>
        <li key={item.invoiceId + ":" + index}><Link href={"/workspace/invoices?invoice=" + item.invoiceId}>{item.invoiceNumber}</Link>
          {" · "}{rupees(item.amountPaise)}{" · "}{displayDate(item.appliedOn)}</li>)}</ul> : <p>There are no invoice allocations.</p>}</section>
    {canManage && payment.unallocatedPaise !== "0" && <PaymentForms key={payment.id} prefix={prefix} credit={payment} />}
    <section className={`surface ${styles.card} ${styles.form}`}><h2>Payment evidence</h2>
      {payment.evidence.length ? <ul className={styles.fileList}>{payment.evidence.map((file) => <li key={file.id}>
        <a href={endpoint + "/evidence/" + file.id}>{file.name}</a> · {Math.ceil(file.size / 1024)} KB</li>)}</ul> : <p>No evidence uploaded.</p>}
      {canManage && <EvidenceForm endpoint={endpoint} />}
    </section>
    {canReverse && !payment.reversal && <ReverseForm endpoint={endpoint} />}
  </section>;
}
