"use client";

import { Sparkles } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { displayDate, rupees } from "../invoices/receivables";
import styles from "../dashboard.module.css";
import { detailHref, numberFormat, type OverviewReport, type Period, type Kpis } from "./report";

export function FinancialInsights({ organizationId, period, metrics, insights }: {
  organizationId: string; period: Period; metrics: Kpis; insights: OverviewReport["insights"];
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState("");
  const evidence: Record<string, string> = {
    overdue: `${rupees(metrics.overdue.amountPaise)} overdue`,
    disputed: `${rupees(metrics.disputed.amountPaise)} disputed`,
    "due-soon": `${rupees(metrics.dueSoon.amountPaise)} due within seven days`,
    "high-risk": `${metrics.highRisk} high-risk ${metrics.highRisk === 1 ? "customer" : "customers"}`,
    efficiency: `${numberFormat.format((metrics.efficiencyBps ?? 0) / 100)}% collection efficiency`,
  };

  async function generate() {
    setPending(true);
    setFeedback("");
    try {
      const response = await fetch(`/api/v1/orgs/${organizationId}/analytics/overview/insights`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(period),
      });
      if (response.status === 429) setFeedback("Wait a minute before requesting another insight.");
      else if (!response.ok) setFeedback("Financial insights could not be generated. Try again later.");
      else router.refresh();
    } catch {
      setFeedback("Financial insights could not be generated. Try again later.");
    } finally {
      setPending(false);
    }
  }

  if (!insights) return <p className={styles.empty}>Financial insights are available to organization owners and admins.</p>;
  if (insights.report) return <>
    <p className={styles.caption}>Generated {displayDate(insights.report.generatedAt.slice(0, 10))} for internal review.</p>
    <ul className={styles.insights}>{insights.report.suggestions.map(({ topic, summary }) => (
      <li key={topic}><Link href={detailHref(period, topic)}>{evidence[topic]}</Link><p>{summary}</p></li>
    ))}</ul>
  </>;
  if (!insights.enabled) return <p className={styles.empty}>The AI insights service is unavailable for this workspace.</p>;
  if (!insights.hasSignals) return <p className={styles.empty}>This period has no receivables signals for AI review.</p>;
  return <div className={styles.insightAction} aria-busy={pending}>
    <button type="button" className="secondary" disabled={pending} onClick={() => void generate()}>
      <Sparkles size={16} aria-hidden="true" />{pending ? "Generating insights…" : "Generate insights"}
    </button>
    {feedback && <p role="alert" className={styles.caption}>{feedback}</p>}
  </div>;
}
