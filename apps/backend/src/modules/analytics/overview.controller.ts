import type { IncomingMessage } from "node:http";
import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post, Query, Req, Res } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiProduces, ApiQuery, ApiTags } from "@nestjs/swagger";
import { TenantAccess } from "../identity/tenant-access.js";
import { object, uuidPipe } from "../receivables/input.js";
import { ApiTenantAccess } from "../receivables/openapi.js";
import { overviewDetailInput, overviewPageSize, overviewRange, type Period } from "./overview-input.js";
import { invoiceFacts, overviewOperations, paymentDetail, paymentRollup, recentTransactions } from "./overview-queries.js";
import { groupOverview, invoiceDetail, overviewCsv } from "./overview-summary.js";
import { OverviewInsightService, overviewInsights } from "./overview-insights.js";

const consistentRead = { isolationLevel: "repeatable read" } as const;
const dateQuery = (name: string) => ApiQuery({ name, required: false, schema: { type: "string", format: "date" } });

@ApiTags("Analytics")
@ApiTenantAccess()
@Controller("orgs/:orgId/analytics")
export class OverviewController {
  constructor(@Inject(TenantAccess) private readonly access: TenantAccess,
    @Inject(OverviewInsightService) private readonly insightService: OverviewInsightService) {}

  @Get("overview")
  @ApiOperation({ summary: "Financial overview for a date range and preceding comparison period" })
  @dateQuery("from")
  @dateQuery("to")
  snapshot(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Query() query: unknown) {
    const range = overviewRange(query);
    return this.access.within(request.headers, org, "read", async (tx, actor) => {
      const report = await this.financialReport(tx, org, range);
      const transactions = await recentTransactions(tx, org, range.period);
      const operations = await overviewOperations(tx, org, actor, range.period);
      const insights = operations ? await overviewInsights(tx, org, range.period, report.metrics) : null;
      return { ...report, transactions, operations, insights };
    }, consistentRead);
  }

  @Post("overview/insights")
  @HttpCode(200)
  @ApiOperation({ summary: "Generate internal financial insights for an owner or admin" })
  insights(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Body() body: unknown) {
    const { period } = overviewRange(object(body, ["from", "to"]));
    return this.insightService.generate(request.headers, org, period);
  }

  @Get("overview/details")
  @ApiOperation({ summary: "Filtered financial overview drill-down" })
  @dateQuery("from")
  @dateQuery("to")
  @ApiQuery({ name: "view", required: true, type: String })
  @ApiQuery({ name: "page", required: false, type: Number })
  details(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Query() query: unknown) {
    const { period, previousPeriod, filter, page } = overviewDetailInput(query);
    return this.access.within(request.headers, org, "read", async (tx) => {
      const details = filter.kind === "collected" || filter.kind === "received"
        ? await paymentDetail(tx, org, period, page, filter.kind === "received" ? filter.value : undefined)
        : invoiceDetail(await invoiceFacts(tx, org, period.to, previousPeriod.to), period, filter, page);
      return { period, page, pageSize: overviewPageSize, ...details };
    }, consistentRead);
  }

  @Get("overview.csv")
  @ApiOperation({ summary: "Export the financial overview as CSV" })
  @dateQuery("from")
  @dateQuery("to")
  @ApiProduces("text/csv")
  @ApiOkResponse({ schema: { type: "string" } })
  @Header("Cache-Control", "private, no-store")
  async csv(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Query() query: unknown,
    @Res({ passthrough: true }) response: { setHeader(name: string, value: string): void }) {
    const range = overviewRange(query);
    const report = await this.access.within(request.headers, org, "read",
      (tx) => this.financialReport(tx, org, range), consistentRead);
    response.setHeader("Content-Type", "text/csv; charset=utf-8");
    response.setHeader("Content-Disposition", `attachment; filename="payflow-overview-${range.period.to}.csv"`);
    return overviewCsv(report);
  }

  private async financialReport(tx: Parameters<typeof invoiceFacts>[0], org: string,
    { period, previousPeriod }: { period: Period; previousPeriod: Period }) {
    const facts = await invoiceFacts(tx, org, period.to, previousPeriod.to);
    const payments = await paymentRollup(tx, org, period, previousPeriod);
    return groupOverview(facts, period, previousPeriod, payments);
  }
}
