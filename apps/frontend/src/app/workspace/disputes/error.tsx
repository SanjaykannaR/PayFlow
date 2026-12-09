"use client";

import styles from "./disputes.module.css";

export default function DisputeError({ reset }: { reset: () => void }) {
  return <section className={`surface ${styles.card} ${styles.stack}`}>
    <h1 className="workspace-title">Disputes are unavailable</h1>
    <div><button type="button" className="secondary" onClick={reset}>Try again</button></div>
  </section>;
}
