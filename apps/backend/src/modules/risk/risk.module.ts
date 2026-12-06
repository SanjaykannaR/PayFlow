import type { IncomingMessage } from "node:http";
import { BadRequestException, Body, Controller, Get, Header, HttpCode, Module, Param, Post, Put, Query, Req, type DynamicModule } from "@nestjs/common";
import { ApiBody, ApiOperation, ApiQuery, ApiTags } from "@nestjs/swagger";
import { riskCategories } from "@payflow/db/schema";
import type { Identity } from "../identity/tenant-access.js";
import { identifier, object, pagination, requiredText, uuidPipe } from "../receivables/input.js";
import { ApiTenantAccess, idSchema } from "../receivables/openapi.js";
import { RiskExplanationService } from "./risk-explanation.js";
import { RiskService } from "./risk-service.js";

const filters = [...riskCategories, "pending"] as const;

@ApiTags("Risk Intelligence")
@ApiTenantAccess()
@Controller("orgs/:orgId/risk")
class RiskController {
  constructor(private readonly risk: RiskService, private readonly explanations: RiskExplanationService) {}

  @Get("dashboard")
  @Header("Cache-Control", "private, no-store")
  dashboard(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string) {
    return this.risk.dashboard(request.headers, org);
  }

  @Get("customers")
  @Header("Cache-Control", "private, no-store")
  @ApiQuery({ name: "limit", required: false, type: Number })
  @ApiQuery({ name: "after", required: false, type: String })
  @ApiQuery({ name: "category", required: false, enum: filters.slice() })
  @ApiQuery({ name: "q", required: false, type: String })
  customers(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string,
    @Query("limit") limit: unknown, @Query("after") after: unknown, @Query("category") category?: typeof filters[number],
    @Query("q") q?: unknown) {
    if (category !== undefined && !filters.includes(category)) throw new BadRequestException("Choose a valid risk category");
    const paging = pagination(limit, after);
    return this.risk.directory(request.headers, org, paging.limit, paging.after, category,
      q === undefined ? undefined : requiredText(q, "Search", 160));
  }

  @Get("customers/:customerId")
  @Header("Cache-Control", "private, no-store")
  @ApiQuery({ name: "before", required: false, type: String })
  customer(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("customerId", uuidPipe) id: string,
    @Query("before") before?: unknown) {
    return this.risk.detail(request.headers, org, id, before === undefined ? undefined : identifier(before, "before"));
  }

  @Get("customers/:customerId/assessments/:assessmentId")
  @Header("Cache-Control", "private, no-store")
  snapshot(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("customerId", uuidPipe) customer: string,
    @Param("assessmentId", uuidPipe) id: string) {
    return this.risk.snapshot(request.headers, org, customer, id);
  }

  @Post("customers/:customerId/assess")
  @HttpCode(200)
  @ApiOperation({ summary: "Recalculate the current customer and open-invoice assessments" })
  assess(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("customerId", uuidPipe) id: string) {
    return this.risk.assessment(request.headers, org, id);
  }

  @Put("thresholds")
  @ApiBody({ schema: { type: "object", required: ["mediumFrom", "highFrom"], properties: {
    mediumFrom: { type: "integer", minimum: 1, maximum: 99 }, highFrom: { type: "integer", minimum: 2, maximum: 100 },
  } } })
  thresholds(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Body() body: unknown) {
    const { mediumFrom, highFrom } = object(body, ["mediumFrom", "highFrom"]);
    if (typeof mediumFrom !== "number" || typeof highFrom !== "number" || !Number.isInteger(mediumFrom) ||
      !Number.isInteger(highFrom) || mediumFrom < 1 || mediumFrom >= highFrom || highFrom > 100) {
      throw new BadRequestException("Enter integer thresholds with 1 ≤ medium < high ≤ 100");
    }
    return this.risk.configure(request.headers, org, mediumFrom, highFrom);
  }

  @Post("customers/:customerId/explanation")
  @HttpCode(200)
  @ApiBody({ schema: { type: "object", required: ["assessmentId"], properties: { assessmentId: idSchema } } })
  explanation(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("customerId", uuidPipe) customer: string,
    @Body() body: unknown) {
    return this.explanations.generate(request.headers, org, customer, identifier(object(body, ["assessmentId"]).assessmentId, "assessmentId"));
  }
}

@Module({ controllers: [RiskController] })
export class RiskModule {
  static register(identity: Identity): DynamicModule {
    return { module: RiskModule, providers: [
      { provide: RiskService, useValue: new RiskService(identity) },
      { provide: RiskExplanationService, useValue: new RiskExplanationService(identity) },
    ] };
  }
}
