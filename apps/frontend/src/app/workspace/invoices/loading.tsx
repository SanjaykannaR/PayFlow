import styles from "./invoice-workspace.module.css";

export default function LoadingInvoices() {
  return <section className={`surface ${styles.skeleton}`} role="status">
    <p className="sr-only">Loading invoices</p>
    <span aria-hidden="true" /><span aria-hidden="true" /><span aria-hidden="true" />
  </section>;
}
