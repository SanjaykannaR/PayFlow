import styles from "./cash-flow.module.css";

export default function Loading() {
  return <section className={styles.page} aria-busy="true" aria-label="Loading Cash Flow">
    <div className={styles.metrics}>{[0, 1, 2, 3, 4, 5].map((key) => <div className={styles.skeleton} key={key} />)}</div>
    <div className={styles.skeleton} />
  </section>;
}
