"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import styles from "./collections.module.css";

export function FollowUp({ prefix, invoiceId, today, date, language = "en", cancel = false }: {
  prefix: string; invoiceId: string; today: string; date?: string; language?: string; cancel?: boolean;
}) {
  const router = useRouter();
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const endpoint = prefix + "/collection-workspace/follow-ups/" + invoiceId;

  async function action(method: "POST" | "PUT", body?: object) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setNotice("");
    setError("");
    try {
      const response = await fetch(endpoint + (method === "POST" ? "/cancel" : ""), { method,
        headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(typeof result?.message === "string" ? result.message : "Unable to update the follow-up.");
      setNotice(method === "POST" ? "Follow-up cancelled." : "Follow-up scheduled for draft and approval review.");
      router.refresh();
    } catch (cause) { setError((cause as Error).message); }
    finally { busy.current = false; setPending(false); }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    await action("PUT", { scheduledOn: fields.get("scheduledOn"), language: fields.get("language") });
  }

  return <div className={styles.stack}>
    <details><summary>Schedule follow-up</summary>
      <form className={`mt-2 ${styles.fields}`} onSubmit={save}>
        <label>Follow-up date<input name="scheduledOn" type="date" min={today} required defaultValue={date && date >= today ? date : today} /></label>
        <label>Follow-up language<select name="language" defaultValue={language}>
          <option value="en">English</option><option value="ta">Tamil</option>
        </select></label>
        <button type="submit" className="secondary" disabled={pending}>Save schedule</button>
      </form>
    </details>
    {cancel && <button type="button" className="secondary w-fit" disabled={pending} onClick={() => void action("POST")}>Cancel follow-up</button>}
    {notice && <p role="status">{notice}</p>}{error && <p role="alert">{error}</p>}
  </div>;
}
