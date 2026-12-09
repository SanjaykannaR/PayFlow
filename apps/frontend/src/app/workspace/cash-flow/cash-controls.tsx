"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { ForecastView } from "./cash-charts";
import {
  categories, displayDate, frequencies, inputMoney, money, moneyInput, path, scenarioKeys, scenarioLabels, timestamp,
  type Assumptions, type Candidate, type Entry, type Report,
} from "./cash-data";
import styles from "./cash-flow.module.css";

function useCashRequest() {
  const router = useRouter();
  const retry = useRef<{ fingerprint: string; key: string } | null>(null);
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  async function send<T>(url: string, payload: object, idempotent = false): Promise<T | undefined> {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    setNotice("");
    try {
      const body = JSON.stringify(payload);
      const fingerprint = url + body;
      if (idempotent && retry.current?.fingerprint !== fingerprint) retry.current = { fingerprint, key: crypto.randomUUID() };
      const response = await fetch(url, { method: "POST", body, headers: { "Content-Type": "application/json",
        ...(idempotent ? { "Idempotency-Key": retry.current!.key } : {}) } });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data) throw new Error(typeof data?.message === "string" ? data.message : "The request could not be completed.");
      retry.current = null;
      return data as T;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The request could not be completed.");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  function done(message: string) {
    setNotice(message);
    router.refresh();
  }
  return { send, done, pending, error, notice, setError, router };
}

function Feedback({ state }: { state: ReturnType<typeof useCashRequest> }) {
  return <>{state.error && <p role="alert" className={styles.negative}>{state.error}</p>}
    {state.notice && <p role="status">{state.notice}</p>}</>;
}

function PolicyFields({ values }: { values: Assumptions }) {
  return <div className={styles.fields}>{scenarioKeys.map((key) => <fieldset className={styles.stack} key={key}>
    <legend>{scenarioLabels[key]}</legend>
    <label className={styles.field}>Collection rate (%)
      <input name={key + "-rate"} inputMode="decimal" type="number" min="0" max="100" step=".01" required defaultValue={values[key].rateBps / 100} />
    </label>
    <label className={styles.field}>Collection delay (days)
      <input name={key + "-days"} type="number" min="0" max="90" required defaultValue={values[key].delayDays} />
    </label>
  </fieldset>)}</div>;
}

function readAssumptions(data: FormData) {
  return Object.fromEntries(scenarioKeys.map((key) => [key, {
    rateBps: Math.round(Number(data.get(key + "-rate")) * 100), delayDays: Number(data.get(key + "-days")),
  }]));
}

export function CashSettingsForms({ endpoint, report }: { endpoint: string; report: Report }) {
  const balance = useCashRequest();
  const assumptions = useCashRequest();
  return <div className={styles.columns}>
    <section id="confirm-balance" className={`surface ${styles.card} ${styles.stack}`}>
      <h2>Confirm available cash</h2>
      <form className={styles.form} onSubmit={async (event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        try {
          const result = await balance.send(endpoint + "/balance", {
            version: report.settingsVersion, openingPaise: moneyInput(data.get("cash"), true),
          }, true);
          if (result) balance.done("Available cash confirmed.");
        } catch (error) { balance.setError((error as Error).message); }
      }}>
        <label className={styles.field}>Available cash (₹)
          <input key={report.settingsVersion} name="cash" inputMode="decimal" required defaultValue={inputMoney(report.openingPaise)} />
        </label>
        <p className="text-muted">Include receipts and expenses already posted. Later ledger movements update this balance.</p>
        <div><button className="primary" disabled={balance.pending}>Confirm balance</button></div>
        <Feedback state={balance} />
      </form>
    </section>
    <section className={`surface ${styles.card} ${styles.stack}`}>
      <h2>Collection assumptions</h2>
      <form className={styles.form} key={report.settingsVersion} onSubmit={async (event) => {
        event.preventDefault();
        const input = readAssumptions(new FormData(event.currentTarget));
        if (await assumptions.send(endpoint + "/assumptions", { version: report.settingsVersion, assumptions: input })) {
          assumptions.done("Collection assumptions saved.");
        }
      }}>
        <PolicyFields values={report.assumptions} />
        <div><button className="secondary" disabled={assumptions.pending}>Save assumptions</button></div>
        <Feedback state={assumptions} />
      </form>
    </section>
  </div>;
}

export function ExpectedDateEditor({ endpoint, report }: { endpoint: string; report: Report }) {
  const state = useCashRequest();
  const [selected, select] = useState("");
  const invoice = report.candidates?.find(({ id }) => id === selected);
  return <form className={`surface ${styles.card} ${styles.form}`} onSubmit={async (event) => {
    event.preventDefault();
    if (!invoice) return;
    const data = new FormData(event.currentTarget);
    const clear = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "clear";
    if (!clear && !data.get("date")) {
      state.setError("Choose an expected date.");
      return;
    }
    if (await state.send(endpoint + "/expected-date", { invoiceId: invoice.id, expectedOn: clear ? null : data.get("date") })) {
      state.done(clear ? "Expected payment date cleared." : "Expected payment date saved.");
    }
  }}>
    <h2>Expected customer payments</h2>
    <div className={styles.fields}>
      <label className={styles.field}>Invoice<select value={selected} onChange={(event) => select(event.target.value)}>
        <option value="">Select an outstanding invoice</option>{report.candidates?.map(({ id, number, balancePaise }) =>
          <option key={id} value={id}>{number} · {money(balancePaise)}</option>)}
      </select></label>
      <label className={styles.field}>Expected payment date
        <input key={selected + invoice?.expectedOn} name="date" type="date" min={report.asOf}
          defaultValue={invoice?.expectedOn ?? ""} disabled={!invoice} />
      </label>
    </div>
    {invoice && <p className="text-muted">Invoice due {displayDate(invoice.dueOn)} · {invoice.historyDays == null
      ? "No eligible settlement history" : invoice.historyDays + " days average late settlement"}</p>}
    <div className={styles.actions}>
      <button className="secondary" disabled={!invoice || state.pending}>Save expected date</button>
      {invoice?.expectedOn && <button className="secondary" type="submit" value="clear" disabled={state.pending}>Clear expected date</button>}
    </div>
    <Feedback state={state} />
  </form>;
}

export function EntryEditor({ endpoint, entry }: { endpoint: string; entry?: Entry }) {
  const state = useCashRequest();
  const [frequency, setFrequency] = useState(entry?.frequency ?? "once");
  const [category, setCategory] = useState(entry?.category ?? "supplier");
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    try {
      const input = { name: data.get("name"), category, frequency, amountPaise: moneyInput(data.get("amount")),
        dueOn: data.get("dueOn"), endsOn: frequency === "once" ? null : data.get("endsOn") || null };
      const result = await state.send(entry ? endpoint + "/entries/" + entry.id + "/edit" : endpoint + "/entries",
        entry ? { version: entry.version, entry: input } : input, !entry);
      if (result) {
        if (!entry) { form.reset(); setFrequency("once"); setCategory("supplier"); }
        state.done(entry ? "Plan updated." : "Plan added.");
      }
    } catch (error) { state.setError((error as Error).message); }
  }
  return <form className={styles.form} onSubmit={save} aria-label={entry ? "Edit " + entry.name : "Create expense or income"}>
    <div className={styles.fields}>
      <label className={styles.field}>Name<input name="name" required maxLength={120} defaultValue={entry?.name} /></label>
      <label className={styles.field}>Category<select value={category} onChange={(event) => {
        const value = event.target.value as Entry["category"];
        setCategory(value);
        if (value === "income") setFrequency("once");
      }}>{Object.entries(categories).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></label>
      <label className={styles.field}>Amount (₹)<input name="amount" inputMode="decimal" required defaultValue={inputMoney(entry?.amountPaise ?? null)} /></label>
      <label className={styles.field}>First due date<input name="dueOn" type="date" required defaultValue={entry?.dueOn} /></label>
      <label className={styles.field}>Frequency<select value={frequency} disabled={category === "income"}
        onChange={(event) => setFrequency(event.target.value as Entry["frequency"])}>
        {Object.entries(frequencies).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
      </select></label>
      {frequency !== "once" && <label className={styles.field}>Last recurrence date<input name="endsOn" type="date" defaultValue={entry?.endsOn ?? ""} /></label>}
    </div>
    <div><button disabled={state.pending} className={entry ? "secondary" : "primary"}>{entry ? "Save plan" : "Add plan"}</button></div>
    <Feedback state={state} />
  </form>;
}

export function OccurrenceForm({ endpoint, entry, today, dueOn }: { endpoint: string; entry: Entry; today: string; dueOn?: string }) {
  const state = useCashRequest();
  const [status, setStatus] = useState("settled");
  return <form className={styles.form} aria-label={"Update payment status for " + entry.name} onSubmit={async (event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if (await state.send(endpoint + "/entries/" + entry.id + "/status", { version: entry.version, dueOn: data.get("dueOn"), state: status,
      ...(status === "settled" ? { settledOn: data.get("settledOn") } : {}) }, true)) state.done("Occurrence status updated.");
  }}>
    <div className={styles.fields}>
      <label className={styles.field}>Occurrence date<input type="date" name="dueOn" required defaultValue={dueOn ?? entry.dueOn} /></label>
      <label className={styles.field}>Payment status<select value={status} onChange={(event) => setStatus(event.target.value)}>
        <option value="settled">{entry.category === "income" ? "Received" : "Paid"}</option><option value="cancelled">Cancelled</option>
      </select></label>
      {status === "settled" && <label className={styles.field}>Settlement date<input type="date" name="settledOn" required max={today} defaultValue={today} /></label>}
    </div>
    <div><button className="secondary" disabled={state.pending}>Save payment status</button></div>
    <Feedback state={state} />
  </form>;
}

export function SaveSnapshot({ endpoint, report }: { endpoint: string; report: Report }) {
  const state = useCashRequest();
  return <div className={styles.stack}><div><button className="secondary" type="button" disabled={state.pending} onClick={async () => {
    const saved = await state.send<{ id: string }>(endpoint + "/snapshots", { days: report.days }, true);
    if (saved) state.router.push(path + "?tab=history&days=" + report.days + "&snapshot=" + saved.id);
  }}>Save forecast snapshot</button></div><Feedback state={state} /></div>;
}

function CollectionList({ invoices }: { invoices: Candidate[] }) {
  return <ul className={styles.rows}>{invoices.map((invoice) => <li className={styles.row} key={invoice.id}>
    <Link className={styles.link} href={"/workspace/invoices?invoice=" + invoice.id}>{invoice.number}</Link>
    <span>Due {displayDate(invoice.dueOn)}</span><strong>{money(invoice.balancePaise)}</strong>
  </li>)}</ul>;
}

export function CashExplanation({ endpoint, report, canManage }: { endpoint: string; report: Report; canManage: boolean }) {
  const state = useCashRequest();
  const [result, setResult] = useState<{ explanations: string[]; priorities: Candidate[] }>();
  return <section className={`surface ${styles.card} ${styles.stack}`}>
    <div className={styles.header}><h2>Cash outlook and collection priorities</h2>
      {canManage && report.aiEnabled && <button className="secondary" type="button" disabled={state.pending} onClick={async () => {
        const response = await state.send<typeof result>(endpoint + "/explain", { days: report.days });
        if (response) setResult(response);
      }}>{state.pending ? "Preparing explanation…" : "Explain forecast with AI"}</button>}
    </div>
    {result ? <ul className={styles.rows}>{result.explanations.map((text) => <li key={text}>{text}</li>)}</ul>
      : <p className="text-muted">{report.aiEnabled && canManage ? "Review the largest undisputed overdue balances or request an AI ranking."
        : "Priorities are based on the largest undisputed overdue balances."}</p>}
    <Feedback state={state} />
    {report.priorities.length ? <CollectionList invoices={result?.priorities ?? report.priorities} /> : <p>No eligible overdue invoices.</p>}
  </section>;
}

export function WhatIf({ endpoint, report }: { endpoint: string; report: Report }) {
  const state = useCashRequest();
  const [result, setResult] = useState<Report>();
  const [dateRows, setDateRows] = useState<number[]>([]);
  const [expenseRows, setExpenseRows] = useState<number[]>([]);
  const [extraRows, setExtraRows] = useState<number[]>([]);
  const next = useRef(0);
  const expenses = report.obligations.filter(({ category }) => category !== "income");
  async function simulate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setResult(undefined);
    const data = new FormData(event.currentTarget);
    try {
      const simulation = await state.send<Report>(endpoint + "/simulate", { days: report.days, assumptions: readAssumptions(data),
        invoiceDates: dateRows.map((row) => ({ invoiceId: data.get("invoice-" + row), date: data.get("date-" + row) })),
        expenseChanges: expenseRows.map((row) => {
          const [entryId, dueOn] = String(data.get("expense-" + row)).split(":");
          return { entryId, dueOn, amountPaise: moneyInput(data.get("amount-" + row)) };
        }),
        extraExpenses: extraRows.map((row) => ({ title: data.get("name-" + row), date: data.get("extra-date-" + row),
          amountPaise: moneyInput(data.get("extra-amount-" + row)) })),
      });
      if (simulation) setResult(simulation);
    } catch (error) { state.setError((error as Error).message); }
  }
  const remove = (row: number, rows: number[], update: (rows: number[]) => void) =>
    <button className="secondary" type="button" onClick={() => { update(rows.filter((value) => value !== row)); setResult(undefined); }}>Remove</button>;
  return <div className={styles.stack}><form className={`surface ${styles.card} ${styles.form}`} onSubmit={simulate} onChange={() => setResult(undefined)}>
    <h2>What-if simulator</h2>
    <p className="text-muted">Compare temporary changes with your saved forecast. Simulations leave cash records and snapshots untouched.</p>
    <PolicyFields values={report.assumptions} />
    <h3>Expected payment dates</h3>
    {dateRows.map((row) => <div className={styles.fields} key={row}>
      <label className={styles.field}>Invoice<select name={"invoice-" + row} required defaultValue="">
        <option value="">Choose an invoice</option>{report.candidates?.map(({ id, number }) => <option key={id} value={id}>{number}</option>)}
      </select></label>
      <label className={styles.field}>Simulated payment date<input name={"date-" + row} type="date" min={report.asOf} required /></label>
      {remove(row, dateRows, setDateRows)}
    </div>)}
    <div><button className="secondary" type="button" disabled={!report.candidates?.length || dateRows.length >= 30}
      onClick={() => { setDateRows([...dateRows, next.current++]); setResult(undefined); }}>Add invoice date change</button></div>
    <h3>Planned expenses</h3>
    {expenseRows.map((row) => <div className={styles.fields} key={row}>
      <label className={styles.field}>Expense occurrence<select name={"expense-" + row} required defaultValue="">
        <option value="">Choose an expense</option>{expenses.map(({ id, dueOn, name }) =>
          <option key={id + dueOn} value={id + ":" + dueOn}>{name} · {displayDate(dueOn)}</option>)}
      </select></label>
      <label className={styles.field}>Simulated amount (₹)<input name={"amount-" + row} inputMode="decimal" required /></label>
      {remove(row, expenseRows, setExpenseRows)}
    </div>)}
    {extraRows.map((row) => <div className={styles.fields} key={row}>
      <label className={styles.field}>Temporary expense<input name={"name-" + row} maxLength={120} required /></label>
      <label className={styles.field}>Due date<input name={"extra-date-" + row} type="date" min={report.asOf} max={report.end} required /></label>
      <label className={styles.field}>Amount (₹)<input name={"extra-amount-" + row} inputMode="decimal" required /></label>
      {remove(row, extraRows, setExtraRows)}
    </div>)}
    <div className={styles.actions}>
      <button className="secondary" type="button" disabled={!expenses.length || expenseRows.length >= 30}
        onClick={() => { setExpenseRows([...expenseRows, next.current++]); setResult(undefined); }}>Change an expense</button>
      <button className="secondary" type="button" disabled={extraRows.length >= 30}
        onClick={() => { setExtraRows([...extraRows, next.current++]); setResult(undefined); }}>Add temporary expense</button>
    </div>
    <div><button className="primary" disabled={state.pending}>{state.pending ? "Calculating…" : "Run simulation"}</button></div>
    <Feedback state={state} />
  </form>
  {result && <ForecastView report={result} simulated />}</div>;
}

export function AssumptionSummary({ report }: { report: Report }) {
  return <section className={`surface ${styles.card} ${styles.stack}`}><h2>Forecast assumptions</h2>
    <ul className={styles.rows}>{scenarioKeys.map((scenario) => <li key={scenario}><strong>{scenarioLabels[scenario]}</strong>
      {" · "}{report.assumptions[scenario].rateBps / 100}% of unpromised balances · {report.assumptions[scenario].delayDays} days additional delay</li>)}</ul>
    <p>Expected dates use invoice due dates, recent settlement history, and confirmed promises within outstanding balances.</p>
    <p>Active disputed amounts are excluded. Planned expenses are included at their scheduled amounts.</p>
    {report.confirmedAt && <p className="text-muted">Cash last confirmed {timestamp(report.confirmedAt)}.</p>}
  </section>;
}
