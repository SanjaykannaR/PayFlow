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
    chart:rows.map(d=>({label:d.date,value:d.value})), items:rows.slice((f.page-1)*25,(f.page-1)*25+limit),total:rows.length,recoveryTrend:[] };
}
export async function generate(tx: Transaction, org: string, type: Kind, f: Filters) {
  const limit = f.format ? 10001 : 25;
  const q = f.format ? {...f,page:1} : f;
  const [organization] = await tx.select({name:organizations.name}).from(organizations).where(eq(organizations.id,org));
  const current = type === "forecast" ? await projection(tx,org,f.period.to,q,limit) : await dataset(tx,org,type,f.period,q,limit);
  if (f.format && current.total>10000) throw new BadRequestException("Export supports 10,000 records. Narrow the filters or reporting period.");
  const previous = type === "forecast" ? await projection(tx,org,f.previousPeriod.to,q,0) : await dataset(tx,org,type,f.previousPeriod,q,0);
  const unit = type==="risk"?"score":type==="behavior"?"days":["activity","workflows"].includes(type)?"runs":"paise";
  return {...current,previous:previous.metrics,previousChart:previous.chart,previousTotal:previous.total,period:f.period,previousPeriod:f.previousPeriod,
    definitions:type==="forecast"?forecastDefinitions:definitions,unit,chartUnit:["risk","behavior","activity","workflows"].includes(type)?"records":"paise",
    generatedAt:new Date().toISOString(),organization:organization.name,title:reports[type],type,page:q.page,filters:{customer:f.customer,status:f.status,risk:f.risk}};
}
export type Report = Awaited<ReturnType<typeof generate>>;

