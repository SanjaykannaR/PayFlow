import type { IncomingMessage } from "node:http";
import { Controller, Get, Header, Param, Query, Req, Res } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { TenantAccess, type Identity } from "../identity/tenant-access.js";
import { uuidPipe } from "../receivables/input.js";
import { ApiTenantAccess } from "../receivables/openapi.js";
import { filters, kind, restricted } from "./report-input.js";
import { csv, pdf } from "./report-export.js";
import { generate } from "./report-service.js";

@ApiTags("Reports")
@ApiTenantAccess()
@Controller("orgs/:orgId/reports")
export class ReportsController {
  constructor(private readonly access: TenantAccess) {}

  @Get(":kind")
  @Header("Cache-Control", "private, no-store")
  async report(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string,
    @Param("kind") rawKind: string, @Query() query: unknown,
    @Res({ passthrough: true }) response: { setHeader(name: string,value: string): void }) {
    const type=kind(rawKind), input=filters(query);
    const result=await this.access.within(request.headers,org,restricted(type)?"owner_read":"read",
      async(tx)=>generate(tx,org,type,input),{isolationLevel:"repeatable read"});
    if(input.format==="csv") {
      response.setHeader("Content-Type","text/csv; charset=utf-8");
      response.setHeader("Content-Disposition",`attachment; filename="payflow-${type}-${input.period.to}.csv"`);
      return csv(result);
    }
    if(input.format==="pdf") {
      response.setHeader("Content-Type","application/pdf");
      response.setHeader("Content-Disposition",`attachment; filename="payflow-${type}-${input.period.to}.pdf"`);
      return pdf(result);
    }
    return result;
  }
}
