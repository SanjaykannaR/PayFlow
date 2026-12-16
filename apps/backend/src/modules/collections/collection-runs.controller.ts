import type { IncomingMessage } from "node:http";
import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req } from "@nestjs/common";
import { ApiAcceptedResponse, ApiBody, ApiHeader, ApiOkResponse, ApiQuery, ApiTags } from "@nestjs/swagger";
import { identifier, object, pagination, uuidPipe } from "../receivables/input.js";
import { ApiTenantAccess, idSchema, listSchema, recordSchema, textSchema, timeSchema } from "../receivables/openapi.js";
import { CollectionsService } from "./collections.service.js";
import { reminderLanguage } from "./collection-policy.js";

@ApiTags("Collections")
@ApiTenantAccess()
@Controller("orgs/:orgId/collection-runs")
export class CollectionRunsController {
  constructor(private readonly collections: CollectionsService) {}

  @Get()
  @ApiQuery({ name: "invoiceId", required: false, schema: idSchema })
  @ApiQuery({ name: "limit", required: false, schema: { type: "integer", minimum: 1, maximum: 100, default: 25 } })
  @ApiQuery({ name: "after", required: false, schema: idSchema })
  @ApiOkResponse({ schema: listSchema(recordSchema({ id: idSchema, invoiceId: idSchema, draftId: { ...idSchema, nullable: true },
    status: { type: "string", enum: ["running", "drafted", "failed", "review"] }, createdAt: timeSchema })) })
  list(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string,
    @Query("invoiceId") invoice: unknown, @Query("limit") rawLimit: unknown, @Query("after") rawAfter: unknown) {
    const { limit, after } = pagination(rawLimit, rawAfter);
    return this.collections.list(request.headers, org, limit, after, invoice === undefined ? undefined : identifier(invoice, "invoiceId"));
  }

  @Get(":runId/history")
  @ApiQuery({ name: "limit", required: false, schema: { type: "integer", minimum: 1, maximum: 100, default: 25 } })
  @ApiQuery({ name: "after", required: false, schema: idSchema })
  @ApiOkResponse({ schema: listSchema(recordSchema({ id: idSchema, actorId: textSchema, action: textSchema,
    createdAt: timeSchema, metadata: { type: "object", additionalProperties: textSchema } })) })
  history(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("runId", uuidPipe) run: string,
    @Query("limit") rawLimit: unknown, @Query("after") rawAfter: unknown) {
    const { limit, after } = pagination(rawLimit, rawAfter);
    return this.collections.history(request.headers, org, run, limit, after);
  }

  @Post()
  @HttpCode(202)
  @ApiHeader({ name: "Idempotency-Key", required: true, schema: idSchema })
  @ApiBody({ schema: { type: "object", required: ["invoiceId"], properties: {
    invoiceId: idSchema, language: { type: "string", enum: ["en", "ta"] },
  }, additionalProperties: false } })
  @ApiAcceptedResponse({ schema: recordSchema({ runId: idSchema }) })
  submit(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) orgId: string,
    @Headers("idempotency-key") key: unknown, @Body() raw: unknown) {
    const { invoiceId, language } = object(raw, ["invoiceId", "language"]);
    return this.collections.submit(request.headers, orgId, identifier(invoiceId, "invoiceId"),
      identifier(key, "Idempotency-Key"), language === undefined ? undefined : reminderLanguage(language));
  }

  @Get(":runId")
  @ApiOkResponse({ schema: recordSchema({ runId: idSchema, invoiceId: idSchema,
    draftId: { ...idSchema, nullable: true }, status: { type: "string", enum: ["running", "drafted", "failed", "review"] } }) })
  status(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) orgId: string,
    @Param("runId", uuidPipe) runId: string) {
    return this.collections.status(request.headers, orgId, runId);
  }
}
