import styles from "../../dashboard.module.css";

export default function LoadingOverviewDetails() {
  return <div className={styles.dashboard} role="status">
    <span className="sr-only">Loading report details…</span>
    <div className={styles.skeleton} aria-hidden="true" />
    <div className={styles.skeleton} aria-hidden="true" />
  </div>;
}
