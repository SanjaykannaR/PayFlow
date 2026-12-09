import type { IncomingMessage } from "node:http";
import { Body, Controller, Get, Header, Headers, HttpCode, Module, Param, Post, Query, Req, type DynamicModule } from "@nestjs/common";
import { ApiBody, ApiHeader, ApiQuery, ApiTags } from "@nestjs/swagger";
import { cashCategories, cashFrequencies } from "@payflow/db/schema";
import type { Identity } from "../identity/tenant-access.js";
import { insightsEnabled } from "../analytics/overview-insights.js";
import { identifier, object, calendarDate, pagination, uuidPipe } from "../receivables/input.js";
import { ApiTenantAccess, dateSchema, idSchema, positivePaiseSchema, recordSchema } from "../receivables/openapi.js";
import { CashAi } from "./cash-ai.js";
import { assumptionsInput, balanceInput, entryInput, horizon, horizons, settlementInput, simulationInput, version } from "./cash-input.js";
import { CashService } from "./cash-service.js";

const versionSchema = { type: "integer", minimum: 0 };
const horizonSchema = { type: "integer", enum: [...horizons] };
const policySchema = recordSchema({ rateBps: { type: "integer", minimum: 0, maximum: 10_000 },
  delayDays: { type: "integer", minimum: 0, maximum: 90 } });
const assumptionSchema = recordSchema({ conservative: policySchema, expected: policySchema, optimistic: policySchema });
const entrySchema = { type: "object", required: ["name", "category", "amountPaise", "dueOn", "frequency"], properties: {
  name: { type: "string", maxLength: 120 }, category: { type: "string", enum: [...cashCategories] },
  amountPaise: positivePaiseSchema, dueOn: dateSchema, frequency: { type: "string", enum: [...cashFrequencies] },
  endsOn: { ...dateSchema, nullable: true },
} };

@ApiTags("Cash Flow Intelligence")
@ApiTenantAccess()
@Controller("orgs/:orgId/cash-flow")
class CashController {
  constructor(private readonly service: CashService, private readonly ai: CashAi) {}

  @Get()
  @Header("Cache-Control", "private, no-store")
  @ApiQuery({ name: "days", required: false, schema: horizonSchema })
  async view(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Query("days") days: unknown) {
    return { ...await this.service.view(req.headers, org, horizon(days ?? 30)), aiEnabled: insightsEnabled() };
  }

  @Get("entries")
  @Header("Cache-Control", "private, no-store")
  entries(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Query("limit") limit: unknown, @Query("after") after: unknown) {
    return this.service.listEntries(req.headers, org, pagination(limit, after));
  }

  @Post("entries")
  @ApiHeader({ name: "Idempotency-Key", required: true, schema: idSchema })
  @ApiBody({ schema: entrySchema })
  create(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Headers("idempotency-key") key: unknown, @Body() raw: unknown) {
    return this.service.create(req.headers, org, identifier(key, "Idempotency-Key"), entryInput(raw));
  }

  @Post("entries/:id/edit")
  @HttpCode(200)
  @ApiBody({ schema: recordSchema({ version: versionSchema, entry: entrySchema }) })
  edit(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("id", uuidPipe) id: string, @Body() raw: unknown) {
    const input = object(raw, ["version", "entry"]);
    return this.service.edit(req.headers, org, id, version(input.version), entryInput(input.entry));
  }

  @Post("entries/:id/status")
  @HttpCode(200)
  @ApiHeader({ name: "Idempotency-Key", required: true, schema: idSchema })
  @ApiBody({ schema: { type: "object", required: ["version", "dueOn", "state"], properties: {
    version: versionSchema, dueOn: dateSchema, state: { type: "string", enum: ["settled", "cancelled"] }, settledOn: dateSchema,
  } } })
  settle(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("id", uuidPipe) id: string,
    @Headers("idempotency-key") key: unknown, @Body() raw: unknown) {
    return this.service.settle(req.headers, org, id, identifier(key, "Idempotency-Key"), settlementInput(raw));
  }

  @Post("balance")
  @HttpCode(200)
  @ApiHeader({ name: "Idempotency-Key", required: true, schema: idSchema })
  @ApiBody({ schema: recordSchema({ version: versionSchema, openingPaise: { type: "string", pattern: "^(0|-?[1-9][0-9]{0,14})$" } }) })
  balance(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Headers("idempotency-key") key: unknown, @Body() raw: unknown) {
    const input = object(raw, ["version", "openingPaise"]);
    return this.service.balance(req.headers, org, identifier(key, "Idempotency-Key"), version(input.version), balanceInput(input.openingPaise));
  }

  @Post("assumptions")
  @HttpCode(200)
  @ApiBody({ schema: recordSchema({ version: versionSchema, assumptions: assumptionSchema }) })
  assumptions(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Body() raw: unknown) {
    const input = object(raw, ["version", "assumptions"]);
    return this.service.assumptions(req.headers, org, version(input.version), assumptionsInput(input.assumptions));
  }

  @Post("expected-date")
  @HttpCode(200)
  @ApiBody({ schema: recordSchema({ invoiceId: idSchema, expectedOn: { ...dateSchema, nullable: true } }) })
  expectedDate(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Body() raw: unknown) {
    const input = object(raw, ["invoiceId", "expectedOn"]);
    return this.service.expectedDate(req.headers, org, identifier(input.invoiceId, "Invoice"),
      input.expectedOn === null ? null : calendarDate(input.expectedOn, "Expected date"));
  }

  @Post("simulate")
  @HttpCode(200)
  @ApiBody({ schema: { type: "object", required: ["days"], properties: {
    days: horizonSchema, assumptions: assumptionSchema,
    invoiceDates: { type: "array", maxItems: 30, items: recordSchema({ invoiceId: idSchema, date: dateSchema }) },
    expenseChanges: { type: "array", maxItems: 30, items: recordSchema({ entryId: idSchema, dueOn: dateSchema, amountPaise: { type: "string" } }) },
    extraExpenses: { type: "array", maxItems: 30, items: recordSchema({ title: { type: "string" }, date: dateSchema, amountPaise: positivePaiseSchema }) },
  } } })
  simulate(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Body() raw: unknown) {
    return this.service.simulate(req.headers, org, simulationInput(raw));
  }

  @Get("snapshots")
  @Header("Cache-Control", "private, no-store")
  snapshots(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Query("limit") limit: unknown, @Query("after") after: unknown) {
    return this.service.snapshots(req.headers, org, pagination(limit, after));
  }

  @Get("snapshots/:id")
  @Header("Cache-Control", "private, no-store")
  saved(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("id", uuidPipe) id: string) {
    return this.service.saved(req.headers, org, id);
  }

  @Post("snapshots")
  @ApiHeader({ name: "Idempotency-Key", required: true, schema: idSchema })
  @ApiBody({ schema: recordSchema({ days: horizonSchema }) })
  snapshot(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Headers("idempotency-key") key: unknown, @Body() raw: unknown) {
    return this.service.snapshot(req.headers, org, identifier(key, "Idempotency-Key"), horizon(object(raw, ["days"]).days));
  }

  @Post("explain")
  @HttpCode(200)
  @ApiBody({ schema: recordSchema({ days: horizonSchema }) })
  explain(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Body() raw: unknown) {
    return this.ai.explain(req.headers, org, horizon(object(raw, ["days"]).days));
  }
}

@Module({ controllers: [CashController] })
export class CashModule {
  static register(identity: Identity): DynamicModule {
    return { module: CashModule, providers: [
      { provide: CashService, useValue: new CashService(identity) },
      { provide: CashAi, useValue: new CashAi(identity) },
    ] };
  }
}
