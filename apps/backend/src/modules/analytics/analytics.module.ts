import type { IncomingMessage } from "node:http";
import { Controller, Get, Inject, Module, Param, Req, type DynamicModule } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";
import { activeDisputeStatusSql, and, eq, exists, gt, sql } from "@payflow/db/queries";
import { customers, disputes, invoices } from "@payflow/db/schema";
import { TenantAccess, type Identity } from "../identity/tenant-access.js";
import { uuidPipe } from "../receivables/input.js";
import { ApiTenantAccess, recordSchema } from "../receivables/openapi.js";
import { summarizeReceivables } from "./receivables-summary.js";
import { OverviewController } from "./overview.controller.js";
import { OverviewInsightService } from "./overview-insights.js";
import { ReportsController } from "../reports/reports.controller.js";
import { ReportConfigurations } from "../reports/report-config.js";

function outstandingInvoices(orgId: string) {
  return and(eq(invoices.organizationId, orgId), eq(invoices.status, "issued"), gt(invoices.balancePaise, 0n));
}

@ApiTags("Analytics")
@ApiTenantAccess()
@Controller("orgs/:orgId/analytics")
class AnalyticsController {
  constructor(@Inject(TenantAccess) private readonly access: TenantAccess) {}

  @Get("overdue-count")
  @ApiOperation({ summary: "Count overdue invoices", description: "Uses the current UTC calendar date." })
  @ApiOkResponse({ schema: recordSchema({ count: { type: "integer", minimum: 0 } }) })
  overdueCount(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) orgId: string) {
    const asOf = new Date().toISOString().slice(0, 10);
    return this.access.within(request.headers, orgId, "read", async (tx) => {
      const [result] = await tx.select({ count: sql<number>`count(*)`.mapWith(Number) }).from(invoices)
        .where(and(outstandingInvoices(orgId), sql`${invoices.dueDate} < ${asOf}`));
      return result;
    });
  }

  @Get("receivables")
  @ApiOperation({ summary: "Receivables aging, invoice risk, and cash inflow forecast", description: "Uses UTC calendar dates and integer paise strings." })
  snapshot(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) orgId: string) {
    const asOf = new Date().toISOString().slice(0, 10);
    return this.access.within(request.headers, orgId, "read", async (tx) => {
      const activeDisputes = tx.select({ id: disputes.id }).from(disputes)
        .where(and(eq(disputes.organizationId, orgId), eq(disputes.invoiceId, invoices.id),
          sql`${disputes.status} in (${activeDisputeStatusSql})`));
      const rows = await tx.select({
        id: invoices.id, number: invoices.number, customer: customers.name,
        dueDate: invoices.dueDate, balancePaise: invoices.balancePaise,
        disputed: exists(activeDisputes).mapWith(Boolean),
        disputedPaise: sql<string | null>`(select d.amount_paise::text from payflow.disputes d
          where d.organization_id=${orgId} and d.invoice_id=${invoices.id} and d.status in (${activeDisputeStatusSql}))`,
      }).from(invoices)
        .innerJoin(customers, and(eq(customers.organizationId, orgId), eq(customers.id, invoices.customerId)))
        .where(outstandingInvoices(orgId));
      return summarizeReceivables(rows.map((row) => ({ ...row, disputedPaise: row.disputedPaise === null ? null : BigInt(row.disputedPaise) })), asOf);
    });
  }
}

@Module({ controllers: [AnalyticsController, OverviewController, ReportsController] })
export class AnalyticsModule {
  static register(identity: Identity): DynamicModule {
    return { module: AnalyticsModule, providers: [
      { provide: TenantAccess, useValue: new TenantAccess(identity) },
      { provide: ReportConfigurations, useValue: new ReportConfigurations(identity) },
      { provide: OverviewInsightService, useValue: new OverviewInsightService(identity) },
    ] };
  }
}
