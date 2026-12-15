import { BadRequestException } from "@nestjs/common";
import { eq, sql } from "@payflow/db/queries";
import { organizations } from "@payflow/db/schema";
import { dateInIndia } from "../action-center/action-policy.js";
import { cashProjection } from "../cash-flow/cash-data.js";
import type { CashReport } from "../cash-flow/cash-forecast.js";
import type { Transaction } from "../identity/tenant-access.js";
import { dataset, type Dataset } from "./report-query.js";
import { reports, definitions, type Kind, type Filters } from "./report-input.js";

const forecastDefinitions = {
  incoming: ["Expected inflows","paise","Sum of expected daily inflows over the 30-day Cash Flow horizon."],
  outgoing: ["Expected outflows","paise","Sum of outstanding planned outflows over the same horizon."],
  closing: ["Expected closing cash","paise","Confirmed opening cash plus expected inflows less planned outflows. Requires a confirmed cash balance."],
};
async function projection(tx: Transaction, org: string, asOf: string, f: Filters, limit: number): Promise<Dataset> {
  if (f.customer || f.status || f.risk) throw new BadRequestException("Organization-wide cash projections require all customers, statuses and risk categories.");
  const live = asOf === new Date().toISOString().slice(0,10);
  const report = live ? await cashProjection(tx,org,dateInIndia(),30) :
    (await tx.execute<{ report: CashReport }>(sql`select report from payflow.cash_snapshots where organization_id=${org} and days=30 and as_of=${asOf} order by created_at desc,id desc limit 1`)).rows[0]?.report;
  const expected = report?.scenarios.expected;
  const rows = (expected?.trend ?? []).map(d => ({date:d.date,label:"Expected inflow",customer:"Organization",detail:"Net flow after outflows",
    value:String(BigInt(d.inflowPaise)-BigInt(d.outflowPaise)),href:"/workspace/cash-flow",bucket:d.date}));
  return { metrics: { incoming:expected?.incomingPaise??null,outgoing:expected?.outgoingPaise??null,closing:expected?.closingPaise??null },
    context: report ? ["Forecast version " + report.version + ". As of " + report.asOf + ". Scenario assumptions " + JSON.stringify(report.assumptions)] : ["No stored 30-day forecast is available for this date."],
    chart:rows.map(d=>({label:d.date,value:d.value})), items:rows.slice((f.page-1)*25,(f.page-1)*25+limit),total:rows.length,recoveryTrend:[] };
}
export async function generate(tx: Transaction, org: string, type: Kind, f: Filters) {
  const limit = f.format ? 10001 : 25;
  const q = f.format ? {...f,page:1} : f;
  const [organization] = await tx.select({name:organizations.name}).from(organizations).where(eq(organizations.id,org));
  const current = type === "forecast" ? await projection(tx,org,f.period.to,q,limit) : await dataset(tx,org,type,f.period,q,limit);
  if (f.format && current.total>10000) throw new BadRequestException("Export supports 10,000 records. Narrow the filters or reporting period.");
  const previous = type === "forecast" ? await projection(tx,org,f.previousPeriod.to,q,0) : await dataset(tx,org,type,f.previousPeriod,q,0);
  if (type === "statement") {
    current.metrics.opening = previous.metrics.outstanding;
    previous.metrics.opening = (await dataset(tx, org, type,
      { from: "1000-01-01", to: new Date(Date.parse(f.previousPeriod.from) - 86400000).toISOString().slice(0, 10) },
      q, 0, true)).metrics.outstanding;
  }
  const unit = type==="risk"?"score":type==="behavior"?"days":["activity","workflows"].includes(type)?"runs":"paise";
  return {...current,previous:previous.metrics,previousChart:previous.chart,previousTotal:previous.total,period:f.period,previousPeriod:f.previousPeriod,
    definitions:type==="forecast"?forecastDefinitions:type==="statement"?{...definitions,
      opening: ["Opening receivables","paise","Outstanding invoice balance at the day before the reporting range. Unapplied customer credit remains in cash receipts and is excluded from invoice receivables. Statement rows show signed invoice, cash, credit, cancellation and write-off activity."]}:definitions,unit,chartUnit:["risk","behavior","activity","workflows"].includes(type)?"records":"paise",
    notes: type === "forecast" ? [...(current.context ?? []), "The 30-day projection starts at the reporting end date. Current projections use the Cash Flow India business date. Historical comparisons require saved 30-day snapshots. Customer and invoice filters are unavailable for organization cash balances.",
      "Forecast assumptions, promises, expected invoice dates, planned expenses and scenario rates follow the Cash Flow module. Unconfirmed cash balances show Unavailable."]
      : ["Closing balances include invoices issued before the selected range. Flow metrics use the inclusive UTC date range. Customer names and invoice due dates use current stored values.",
        "Risk categories use recorded assessments as of closing. Operational outcomes show latest status for runs created in the range. Backdated corrections can restate reports."],
    generatedAt:new Date().toISOString(),organization:organization.name,title:reports[type],type,page:q.page,filters:{customer:f.customer,status:f.status,risk:f.risk}};
}
export type Report = Awaited<ReturnType<typeof generate>>;

