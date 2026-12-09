import { displayDate, rupees, type CaseDetail } from "./dispute-data";
import styles from "./disputes.module.css";

const act = "https://indiacode.gov.in/server/api/core/bitstreams/0a6e666f-ea51-4b64-b92c-74fae64c80b7/content";
const scheme = "https://ramp.msme.gov.in/ramp/RAMP-initiative/mse-odr/mse-odr-scheme";
const samadhaan = "https://ramp.msme.gov.in/ramp/RAMP-initiative/msme-samadhaan/msme-samadhaan";

export function MsmeEscalation({ dispute, today }: { dispute: CaseDetail; today: string }) {
  const overdue = dispute.invoice.dueOn < today && BigInt(dispute.invoice.balancePaise) > BigInt(0);
  return <section id="msme-escalation" className={`surface ${styles.card} ${styles.stack}`}>
    <h2>India MSME payment escalation</h2>
    <p>Invoice due {displayDate(dispute.invoice.dueOn)} · {overdue ? "Overdue in PayFlow" : "No overdue invoice balance"} ·
      {" "}{rupees(dispute.invoice.balancePaise)} outstanding.</p>
    <p className={styles.notice}>Statutory eligibility requires separate review. PayFlow's invoice due date and dispute status alone cannot establish eligibility.</p>
    <p>Chapter V of the MSMED Act covers delayed payments to eligible micro and small suppliers. Verify the supplier's classification,
      valid Udyam registration, and whether the registration and supply dates support the case. The Ministry lists valid Udyam registration for micro and small applicants.
      {" "}<a className={styles.link} href={samadhaan}>Ministry eligibility guidance</a></p>
    <p>Section 15 uses the written payment date, subject to a maximum of 45 days from acceptance or deemed acceptance. Without written terms,
      use the appointed-day rule in sections 2 and 15. Written objections within 15 days can affect the acceptance date.
      Sections 16–18 address interest and references to the facilitation council.
      {" "}<a className={styles.link} href={act}>MSMED Act with amendments on India Code</a></p>
    <fieldset className={styles.checklist}><legend>Prepare for an internal eligibility review</legend>
      {["Verify the supplier’s Udyam record and classification for the transaction.",
        "Collect the contract or purchase order, invoice, delivery or service acceptance, and written objections.",
        "Reconcile receipts, disputed principal, and correspondence before approving any escalation."].map((item) =>
        <label key={item}><input type="checkbox" />{item}</label>)}
    </fieldset>
    <p>After internal review, consult the Ministry guidance for the official process. New delayed-payment applications go through the MSME ODR portal.
      {" "}<a className={styles.link} href={scheme}>Ministry's ODR scheme</a>
      {" · "}<a className={styles.link} href="https://odr.msme.gov.in/">Official MSME ODR portal</a></p>
  </section>;
}
