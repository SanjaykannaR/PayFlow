import styles from "./disputes.module.css";

export default function Loading() {
  return <section className={styles.page} aria-busy="true" aria-label="Loading disputes">
    <div className={styles.metrics}>{[1, 2, 3, 4, 5, 6].map((item) => <div className={styles.skeleton} key={item} />)}</div>
    <div className={styles.skeleton} />
  </section>;
}
