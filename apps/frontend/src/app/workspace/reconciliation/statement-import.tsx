"use client";

import { useRef, useState, type FormEvent } from "react";
import { displayDate, rupees } from "../invoices/receivables";
import { api } from "./reconciliation-data";
import styles from "./reconciliation.module.css";

const fieldLabels = { date: "Transaction date", amount: "Amount", reference: "Reference", description: "Description",
  direction: "Direction", credit: "Credit", debit: "Debit" };
const statementSample = "Date,Amount,Reference,Description,Direction\r\n" +
  "2026-01-05,1250.00,DEMO-CREDIT,Sample customer payment,CR\r\n" +
  "2026-01-06,75.00,DEMO-DEBIT,Sample bank fee,DR\r\n";
const guesses: Record<keyof typeof fieldLabels, string[]> = {
  date: ["date", "transactiondate", "valuedate", "postedon"],
  amount: ["amount", "transactionamount", "amountinr"],
  reference: ["reference", "transactionreference", "utr", "ref", "transactionid"],
  description: ["description", "narration", "particulars", "details"],
  direction: ["direction", "type", "creditdebit", "drcr", "crdr"],
  credit: ["credit", "creditamount", "deposit", "depositamount", "depositamt"],
  debit: ["debit", "debitamount", "withdrawal", "withdrawalamount", "withdrawalamt"],
};
type Preview = { source: string; rows: { rowNumber: number; postedOn: string; amountPaise: string; reference: string | null;
  description: string; duplicate: boolean }[]; errors: { rowNumber: number; message: string }[] };
type ImportResult = { imported: number; duplicates: number; replayed: boolean };

export function StatementImport({ prefix, onImport }: { prefix: string; onImport: () => void }) {
  const [file, setFile] = useState<File>();
  const [columns, setColumns] = useState<string[]>([]);
  const [preview, setPreview] = useState<{ report: Preview; mapping: string }>();
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [fileVersion, setFileVersion] = useState(0);
  const [split, setSplit] = useState(false);

  async function upload<T>(endpoint: string, statement: File, mapping?: string) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    try {
      const body = new FormData();
      body.set("file", statement);
      if (mapping) body.set("mapping", mapping);
      return await api<T>(prefix + endpoint, { method: "POST", body });
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  async function inspect(statement: File | undefined) {
    setFile(statement);
    setFileVersion((version) => version + 1);
    setColumns([]);
    setSplit(false);
    setPreview(undefined);
    setNotice("");
    if (!statement) return;
    if (statement.size > 60_000) {
      setError("Choose a CSV file up to 60 KB.");
      return;
    }
    const result = await upload<{ columns: string[] }>("/inspect", statement);
    if (result) {
      setColumns(result.columns);
      setSplit(!result.columns.some((column) => guesses.amount.includes(column.toLowerCase().replace(/[^a-z0-9]/g, ""))) &&
        result.columns.some((column) => [...guesses.credit, ...guesses.debit].includes(column.toLowerCase().replace(/[^a-z0-9]/g, ""))));
    }
  }

  async function compare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file) return;
    const fields = new FormData(event.currentTarget);
    const mapping = JSON.stringify(Object.fromEntries(Array.from(fields).filter(([, value]) => value !== "")));
    const report = await upload<Preview>("/preview", file, mapping);
    if (report) setPreview({ report, mapping });
  }

  async function commit() {
    if (!file || !preview || preview.report.errors.length) return;
    const result = await upload<ImportResult>("/imports", file, preview.mapping);
    if (!result) return;
    setNotice(result.replayed
      ? "This statement was already imported. " + result.imported + " rows are in its original import."
      : result.imported + " rows imported, including " + result.duplicates + " duplicates.");
    setPreview(undefined);
    onImport();
  }

  return <details className={`surface ${styles.card}`}>
    <summary className="cursor-pointer font-semibold">Import bank statement</summary>
    <div className={`mt-4 ${styles.stack}`}>
      <p className="text-muted" id="statement-csv-help">
        Choose a UTF-8 CSV with column headers, transaction dates, and amounts in INR. Use one amount column or separate
        credit and debit columns. The limit is 500 rows and 60 KB. After choosing a file, map its columns and preview
        the transactions before importing.
      </p>
      <a className="secondary w-fit" href={`data:text/csv;charset=utf-8,${encodeURIComponent(statementSample)}`}
        download="payflow-bank-statement-sample.csv">Download sample bank CSV</a>
      <label className={styles.label}>Bank statement CSV
        <input type="file" accept=".csv,text/csv" aria-describedby="statement-csv-help" disabled={pending}
          onChange={(event) => void inspect(event.target.files?.[0])} />
      </label>
      {columns.length > 0 && <form key={fileVersion} className={styles.stack} onSubmit={compare} onChange={() => setPreview(undefined)}>
        <div className={styles.fields}>
          <label>Statement source<input name="source" required maxLength={80} placeholder="e.g. operating account" /></label>
          <label>Date format<select name="dateFormat" defaultValue="iso">
            <option value="iso">YYYY-MM-DD</option><option value="dmy">DD/MM/YYYY</option><option value="mdy">MM/DD/YYYY</option>
          </select></label>
          <label>Amount layout<select value={split ? "split" : "single"} onChange={(event) => setSplit(event.target.value === "split")}>
            <option value="single">Single amount column</option><option value="split">Separate credit and debit columns</option>
          </select></label>
          {Object.entries(fieldLabels).map(([field, label]) => {
            const key = field as keyof typeof fieldLabels;
            if (split ? key === "amount" || key === "direction" : key === "credit" || key === "debit") return null;
            const required = key === "date" || key === "amount";
            const suggested = columns.find((column) => guesses[key].includes(column.toLowerCase().replace(/[^a-z0-9]/g, "")));
            return <label key={key}>{label} column<select name={key} required={required} defaultValue={suggested ?? ""}>
              <option value="">{required ? "Choose a column" : "Not mapped"}</option>
              {columns.map((column) => <option key={column}>{column}</option>)}
            </select></label>;
          })}
        </div>
        <p className="text-muted">Use the same source label for each statement from the same account.</p>
        <button className="secondary w-fit" disabled={pending}>Preview statement</button>
      </form>}
      {preview && <section className={styles.stack} aria-label="Statement preview">
        <h2>Import preview</h2>
        <p>{preview.report.rows.length} valid rows · {preview.report.rows.filter((row) => row.duplicate).length} duplicates · {preview.report.errors.length} errors</p>
        {preview.report.errors.length > 0 && <ul role="alert" className={styles.reasons}>{preview.report.errors.map((row) =>
          <li key={row.rowNumber}>Record {row.rowNumber} · {row.message}</li>)}</ul>}
        {preview.report.rows.length > 0 && <div className={styles.tableScroll}><table className={styles.table}>
          <thead><tr>{["Record", "Date", "Amount", "Reference", "Description", "Status"].map((label) => <th scope="col" key={label}>{label}</th>)}</tr></thead>
          <tbody>{preview.report.rows.slice(0, 12).map((row) => <tr key={row.rowNumber}>
            <td>{row.rowNumber}</td><td>{displayDate(row.postedOn)}</td><td>{rupees(row.amountPaise)}</td>
            <td>{row.reference || "—"}</td><td>{row.description || "—"}</td><td>{row.duplicate ? "Duplicate" : "Ready"}</td>
          </tr>)}</tbody>
        </table></div>}
        {preview.report.rows.length > 12 && <p>Showing the first 12 valid rows.</p>}
        <button className="primary w-fit" type="button" disabled={pending || preview.report.errors.length > 0}
          onClick={() => void commit()}>Import statement</button>
      </section>}
      {pending && <p role="status">Processing statement…</p>}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  </details>;
}
