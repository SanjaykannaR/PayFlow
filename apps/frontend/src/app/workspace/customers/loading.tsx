import styles from "./customers.module.css";

export default function LoadingCustomers() {
  return <section className={styles.page} role="status"><span className="sr-only">Loading customers…</span>
    <div className={styles.skeleton} aria-hidden="true" /><div className={styles.skeleton} aria-hidden="true" />
  </section>;
}
