import styles from "./action-center.module.css";

export default function LoadingActions() {
  return <section className={styles.page} aria-busy="true">
    <h1 className="workspace-title">Action Center</h1><p role="status">Loading tasks…</p>
    <div className={styles.metrics} aria-hidden="true">{Array.from({ length: 6 }, (_, index) =>
      <div key={index} className={styles.skeleton} />)}</div>
  </section>;
}
