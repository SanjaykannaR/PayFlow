"use client";

import styles from "./cash-flow.module.css";

export default function CashError({ reset }: { reset: () => void }) {
  return <section className={`surface ${styles.card} ${styles.stack}`}>
    <h1 className="workspace-title">Cash Flow is unavailable</h1>
    <div><button type="button" className="secondary" onClick={reset}>Try again</button></div>
  </section>;
}
