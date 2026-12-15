import type { IncomingMessage } from "node:http";
import { Body, Controller, Delete, Get, Header, Inject, Param, Post, Query, Req, Res, StreamableFile } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { TenantAccess } from "../identity/tenant-access.js";
import { uuidPipe } from "../receivables/input.js";
import { ApiTenantAccess } from "../receivables/openapi.js";
import { filters, kind, restricted } from "./report-input.js";
import { csv, pdf } from "./report-export.js";
import { generate } from "./report-service.js";
import { ReportConfigurations } from "./report-config.js";

@ApiTags("Reports")
@ApiTenantAccess()
@Controller("orgs/:orgId/reports")
export class ReportsController {
  constructor(@Inject(TenantAccess) private readonly access: TenantAccess,
    @Inject(ReportConfigurations) private readonly configs: ReportConfigurations) {}

  @Get("configurations")
  @Header("Cache-Control", "private, no-store")
  configurations(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string) {
    return this.configs.list(request.headers, org);
  }

  @Post("configurations")
  save(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Body() body: unknown) {
    return this.configs.save(request.headers, org, body);
  }

  @Delete("configurations/:id")
  remove(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("id", uuidPipe) id: string) {
    return this.configs.remove(request.headers, org, id);
  }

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
      return new StreamableFile(await pdf(result));
    }
    return result;
  }
}
