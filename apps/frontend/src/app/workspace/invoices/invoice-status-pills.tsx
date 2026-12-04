import type { Invoice } from "./receivables";

const documentLabels = { draft: "Draft", issued: "Issued", cancelled: "Cancelled", written_off: "Written off" };
const paymentLabels = { not_applicable: "", unpaid: "Unpaid", partially_paid: "Partially paid", paid: "Paid" };

export function InvoiceStatusPills({ invoice }: { invoice: Pick<Invoice, "status" | "creditPaise" | "balancePaise" |
  "paymentStatus" | "overdue" | "disputeStatus"> }) {
  return <div className="flex flex-wrap gap-1.5">
    <span className="status-tag" data-tone={invoice.status === "issued" ? "indigo" : "slate"}>{documentLabels[invoice.status]}</span>
    {invoice.paymentStatus !== "not_applicable" && <span className="status-tag" data-tone={invoice.paymentStatus === "paid" ? "green" : "slate"}>
      {paymentLabels[invoice.paymentStatus]}
    </span>}
    {invoice.status === "issued" && invoice.balancePaise === "0" && invoice.creditPaise !== "0" &&
      <span className="status-tag" data-tone="green">Settled with credit</span>}
    {invoice.overdue && <span className="status-tag" data-tone="amber">Overdue</span>}
    {invoice.disputeStatus && <span className="status-tag" data-tone="rose">Disputed</span>}
  </div>;
}
