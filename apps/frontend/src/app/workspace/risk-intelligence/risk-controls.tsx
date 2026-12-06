"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import type { Thresholds } from "./risk-data";
import styles from "./risk.module.css";

function useRiskAction() {
  const router = useRouter();
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  async function send(path: string, method: "POST" | "PUT", success: string, body?: object) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const result = await fetch(path, { method, ...(body ? { headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body) } : {}) });
      if (!result.ok) {
        const failure = await result.json().catch(() => null);
        throw new Error(typeof failure?.message === "string" ? failure.message : "Risk service is temporarily unavailable.");
      }
      setMessage(success);
      router.refresh();
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); inFlight.current = false; }
  }
  return { send, busy, error, message };
}

function Feedback({ error, message }: { error: string; message: string }) {
  return <>{error && <p role="alert">{error}</p>}{message && <p role="status">{message}</p>}</>;
}

export function ThresholdForm({ prefix, current }: { prefix: string; current: Thresholds }) {
  const action = useRiskAction();
  async function update(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    await action.send(prefix + "/thresholds", "PUT", "Thresholds saved. Customer reassessments are queued.", {
      mediumFrom: Number(fields.get("mediumFrom")), highFrom: Number(fields.get("highFrom")),
    });
  }
  return <details className={`surface ${styles.card}`}>
    <summary className="cursor-pointer font-semibold">Configure thresholds</summary>
    <form className={`mt-3 ${styles.stack}`} onSubmit={update}>
      <div className={styles.fields}>
        <label>Medium starts at<input name="mediumFrom" type="number" required min={1} max={99} defaultValue={current.mediumFrom} /></label>
        <label>High starts at<input name="highFrom" type="number" required min={2} max={100} defaultValue={current.highFrom} /></label>
        <button className="primary" disabled={action.busy}>Save thresholds</button>
      </div>
      <Feedback {...action} />
    </form>
  </details>;
}

export function RiskControls({ endpoint, assessmentId, explainEnabled, archived }: {
  endpoint: string; assessmentId?: string; explainEnabled: boolean; archived: boolean;
}) {
  const action = useRiskAction();
  return <div className={styles.stack}>
    <div className={styles.actions}>
      {!archived && <button type="button" className="secondary" disabled={action.busy}
        onClick={() => void action.send(endpoint + "/assess", "POST", "Assessment refreshed.")}>Recalculate assessment</button>}
      {assessmentId && explainEnabled && <button type="button" className="primary" disabled={action.busy}
        onClick={() => void action.send(endpoint + "/explanation", "POST", "Agent explanation ready.", { assessmentId })}>
        Explain with AI
      </button>}
    </div>
    {action.busy && <p role="status">Working on the assessment…</p>}
    <Feedback {...action} />
  </div>;
}
