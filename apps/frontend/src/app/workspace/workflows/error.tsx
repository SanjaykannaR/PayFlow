"use client";

import styles from "./workflows.module.css";

export default function ErrorPage({ reset }: { reset: () => void }) {
  return <section className={`surface ${styles.card} ${styles.stack}`}>
    <h1 className="workspace-title">Workflows are unavailable</h1>
    <div><button type="button" className="secondary" onClick={reset}>Try again</button></div>
  </section>;
}
