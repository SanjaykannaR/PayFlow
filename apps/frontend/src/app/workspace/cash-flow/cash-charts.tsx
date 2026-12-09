"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import Link from "next/link";
import { categories, displayDate, money, scenarioKeys, scenarioLabels, type Report, type Scenario, type ScenarioReport } from "./cash-data";
import styles from "./cash-flow.module.css";

const palette = { conservative: "#a53868", expected: "#6546cc", optimistic: "#137b72" };
const compact = new Intl.NumberFormat("en-IN", { notation: "compact", maximumFractionDigits: 1 });

function BalanceTrend({ report, scenario }: { report: Report; scenario: Scenario }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [point, setPoint] = useState(0);
  const current = report.scenarios[scenario].trend[Math.min(point, report.days)];
  useEffect(() => {
    const element = canvas.current;
    if (!element || report.openingPaise === null) return;
    const draw = () => {
      const context = element.getContext("2d");
      if (!context) return;
      const { width, height } = element.getBoundingClientRect();
      const ratio = window.devicePixelRatio || 1;
      element.width = width * ratio;
      element.height = height * ratio;
      context.scale(ratio, ratio);
      const series = scenarioKeys.map((key) => report.scenarios[key].trend.map(({ balancePaise }) => Number(balancePaise) / 100));
      const values = series.flat();
      const upper = Math.max(1, ...values);
      const lower = Math.min(0, ...values);
      const left = Math.min(76, width * .28);
      const plotWidth = Math.max(5, width - left - 10);
      const plotHeight = Math.max(5, height - 32);
      const x = (index: number) => left + index / report.days * plotWidth;
      const y = (value: number) => 6 + (upper - value) / (upper - lower) * plotHeight;
      context.font = "11px system-ui, sans-serif";
      for (const level of new Set([upper, (upper + lower) / 2, lower, 0])) {
        const line = y(level);
        context.strokeStyle = level === 0 ? "#b8aacb" : "#ece5f4";
        context.fillStyle = "#625d75";
        context.beginPath();
        context.moveTo(left, line);
        context.lineTo(left + plotWidth, line);
        context.stroke();
        if (level !== 0 || lower === 0 || upper === 0) context.fillText("₹" + compact.format(level), 0, Math.max(11, line));
      }
      series.forEach((line, index) => {
        const key = scenarioKeys[index];
        context.strokeStyle = palette[key];
        context.lineWidth = key === scenario ? 3 : 1.6;
        context.setLineDash(key === scenario ? [] : [5, 4]);
        context.beginPath();
        line.forEach((value, day) => { if (day === 0) context.moveTo(x(day), y(value)); else context.lineTo(x(day), y(value)); });
        context.stroke();
      });
      context.setLineDash([]);
      const day = Math.min(point, report.days);
      context.fillStyle = palette[scenario];
      context.beginPath();
      context.arc(x(day), y(Number(current.balancePaise) / 100), 4.5, 0, Math.PI * 2);
      context.fill();
    };
    const resize = new ResizeObserver(draw);
    resize.observe(element);
    draw();
    return () => resize.disconnect();
  }, [report, scenario, point, current.balancePaise]);

  if (report.openingPaise === null) return <p className="text-muted">Confirm available cash to see the projected balance trend.</p>;
  return <div className={styles.stack}>
    <div className={styles.legend}>{scenarioKeys.map((key) => <span key={key} style={{ "--series": palette[key] } as CSSProperties}>
      {scenarioLabels[key]}</span>)}</div>
    <canvas ref={canvas} className={styles.chart} role="img" aria-label="Projected daily closing balances for the three forecast scenarios" />
    <div className={styles.header}><span>{displayDate(report.asOf)}</span><span>{displayDate(report.end)}</span></div>
    <label className={styles.field}>Inspect a forecast date
      <input aria-valuetext={displayDate(current.date)} className={styles.range} type="range" min="0" max={report.days}
        value={Math.min(point, report.days)} onChange={(event) => setPoint(Number(event.target.value))} />
    </label>
    <output>{displayDate(current.date)} · {scenarioLabels[scenario]} closing {money(current.balancePaise)}
      {" · "}Receipts {money(current.inflowPaise)} · Expenses {money(current.outflowPaise)}</output>
  </div>;
}

function Bar({ label, amount, max, outgoing = false }: { label: string; amount: string; max: bigint; outgoing?: boolean }) {
  const percent = max > BigInt(0) ? Number(BigInt(amount) * BigInt(1000) / max) / 10 : 0;
  return <div><div className={styles.barTitle}><span>{label}</span><strong>{money(amount)}</strong></div>
    <div className={styles.track} data-outgoing={outgoing} aria-hidden="true"><span style={{ width: percent + "%" }} /></div>
  </div>;
}

function MetricCards({ report, scenario }: { report: Report; scenario: ScenarioReport }) {
  const fields = [
    ["Current cash balance", report.openingPaise], ["Expected incoming payments", scenario.incomingPaise],
    ["Upcoming expenses", scenario.outgoingPaise], ["Projected closing balance", scenario.closingPaise],
    ["Potential cash shortage", scenario.shortagePaise], ["Minimum projected cash balance", scenario.minimumPaise],
  ];
  return <dl className={styles.metrics}>{fields.map(([label, amount]) => <div className={`surface ${styles.card}`} key={label}>
    <dt>{label}</dt><dd className={amount?.startsWith("-") || (label === "Potential cash shortage" && amount !== "0" && amount !== null)
      ? styles.negative : undefined}>{money(amount)}</dd></div>)}</dl>;
}

export function ForecastView({ report, simulated = false }: { report: Report; simulated?: boolean }) {
  const [scenario, setScenario] = useState<Scenario>("expected");
  const current = report.scenarios[scenario];
  const max = BigInt(current.incomingPaise) > BigInt(current.outgoingPaise) ? BigInt(current.incomingPaise) : BigInt(current.outgoingPaise);
  const outflow = BigInt(current.outgoingPaise);
  const baselineClosing = report.baselineClosingPaise?.[scenario];
  return <div className={styles.stack}>
    <div className={styles.header}><div><h2 className={styles.title}>{simulated ? "What-if projection" : "Cash projection"}</h2>
      <p className="text-muted">{displayDate(report.asOf)} through {displayDate(report.end)} · India Standard Time</p></div>
      <label className={styles.field}>Displayed scenario<select value={scenario} onChange={(event) => setScenario(event.target.value as Scenario)}>
        {scenarioKeys.map((key) => <option key={key} value={key}>{scenarioLabels[key]}</option>)}
      </select></label></div>
    <MetricCards report={report} scenario={current} />
    {baselineClosing != null && current.closingPaise !== null &&
      <p className={styles.notice}>Closing balance change versus saved assumptions {money(String(
        BigInt(current.closingPaise) - BigInt(baselineClosing)))}</p>}
    <div className={styles.columns}>
      <section className={`surface ${styles.card} ${styles.stack}`}><h2>Cash balance trend</h2><BalanceTrend report={report} scenario={scenario} /></section>
      <section className={`surface ${styles.card} ${styles.stack}`}><h2>Inflows versus outflows</h2>
        <Bar label="Projected receipts" amount={current.incomingPaise} max={max} />
        <Bar label="Planned expenses" amount={current.outgoingPaise} max={max} outgoing />
        <dl className={styles.rows}>
          <div className={styles.barTitle}><dt>Invoice collections</dt><dd>{money(current.sources.invoicesPaise)}</dd></div>
          <div className={styles.barTitle}><dt>Allocated payment promises</dt><dd>{money(current.sources.promisesPaise)}</dd></div>
          <div className={styles.barTitle}><dt>Other income</dt><dd>{money(current.sources.manualPaise)}</dd></div>
        </dl>
        <p className="text-muted">Excluded disputed balance {money(report.disputedPaise)} across {report.disputedCount} invoices.</p>
      </section>
    </div>
    <div className={styles.columns}>
      <section className={`surface ${styles.card} ${styles.stack}`}><h2>Scenario comparison</h2>
        <div className={styles.tableWrap}><table className={styles.table}>
          <thead><tr><th scope="col">Scenario</th><th scope="col">Closing</th><th scope="col">Lowest</th></tr></thead>
          <tbody>{scenarioKeys.map((key) => <tr key={key}><th scope="row">{scenarioLabels[key]}</th>
            <td>{money(report.scenarios[key].closingPaise)}</td><td>{money(report.scenarios[key].minimumPaise)}</td></tr>)}</tbody>
        </table></div>
        <h3>Potential shortage dates</h3>
        {report.openingPaise === null ? <p>Confirm cash to identify shortages.</p> : current.shortageDates.length ? <details open>
          <summary>{current.shortageDates.length} projected shortage days from {displayDate(current.shortageDates[0])}</summary>
          <ul className={styles.rows}>{current.shortageDates.map((date) => <li key={date}>
            {displayDate(date)} · {money(current.trend.find((point) => point.date === date)?.balancePaise ?? null)}</li>)}</ul>
        </details> : <p>The {scenarioLabels[scenario].toLowerCase()} scenario shows no daily closing shortfall.</p>}
      </section>
      <section className={`surface ${styles.card} ${styles.stack}`}><h2>Expense distribution</h2>
        {!report.expenseBreakdown.length && <p className="text-muted">No planned expenses in this period.</p>}
        {report.expenseBreakdown.map(({ category, amountPaise }) =>
          <Bar key={category} label={categories[category]} amount={amountPaise} max={outflow} outgoing />)}
      </section>
    </div>
    <section className={`surface ${styles.card} ${styles.stack}`}><h2>Upcoming obligations</h2>
      {!report.obligations.some(({ category }) => category !== "income") && <p className="text-muted">No open expenses in this period.</p>}
      <ul className={styles.rows}>{report.obligations.filter(({ category }) => category !== "income").slice(0, 16).map((item) => <li
        className={styles.row} key={item.id + item.dueOn}><strong>{item.name}</strong>
        <span>{displayDate(item.dueOn)}{item.dueOn < report.asOf && " · Overdue"}</span><span>{money(item.amountPaise)}</span></li>)}</ul>
      {!simulated && report.candidates && <Link className={styles.link} href={"/workspace/cash-flow?tab=entries&days=" + report.days}>View expense plans</Link>}
    </section>
  </div>;
}
