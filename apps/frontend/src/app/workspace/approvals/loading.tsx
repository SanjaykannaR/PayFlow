import styles from "./approvals.module.css";

export default function LoadingApprovals() {
  return <section className={styles.page} aria-busy="true">
    <h1 className="workspace-title">Approval Center</h1>
    <p role="status">Loading approval requests…</p>
    <div className={styles.metrics} aria-hidden="true">{Array.from({ length: 6 }, (_, index) =>
      <div className={`surface ${styles.skeleton}`} key={index} />)}</div>
  </section>;
}
