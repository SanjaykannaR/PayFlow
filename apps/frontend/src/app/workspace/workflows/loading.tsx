import styles from "./workflows.module.css";

export default function Loading() {
  return <section className={styles.page} aria-busy="true" aria-label="Loading workflows">
    <div className={styles.metrics}>{[0, 1, 2, 3, 4, 5].map((item) => <div className={styles.skeleton} key={item} />)}</div>
    <div className={styles.skeleton} />
  </section>;
}
