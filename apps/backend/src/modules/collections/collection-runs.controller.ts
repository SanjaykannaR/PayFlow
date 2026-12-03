import type { IncomingMessage } from "node:http";
import { Body, Controller, Get, Headers, HttpCode, Param, Post, Req } from "@nestjs/common";
import { ApiAcceptedResponse, ApiBody, ApiHeader, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { identifier, object, uuidPipe } from "../receivables/input.js";
import { ApiTenantAccess, idSchema, recordSchema } from "../receivables/openapi.js";
import { CollectionsService } from "./collections.service.js";

@ApiTags("Collections")
@ApiTenantAccess()
@Controller("orgs/:orgId/collection-runs")
export class CollectionRunsController {
  constructor(private readonly collections: CollectionsService) {}

  @Post()
  @HttpCode(202)
  @ApiHeader({ name: "Idempotency-Key", required: true, schema: idSchema })
  @ApiBody({ schema: { ...recordSchema({ invoiceId: idSchema }), additionalProperties: false } })
  @ApiAcceptedResponse({ schema: recordSchema({ runId: idSchema }) })
  submit(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) orgId: string,
    @Headers("idempotency-key") key: unknown, @Body() raw: unknown) {
    const { invoiceId } = object(raw, ["invoiceId"]);
    return this.collections.submit(request.headers, orgId, identifier(invoiceId, "invoiceId"),
      identifier(key, "Idempotency-Key"));
  }

  @Get(":runId")
  @ApiOkResponse({ schema: recordSchema({ runId: idSchema, invoiceId: idSchema,
    draftId: { ...idSchema, nullable: true }, status: { type: "string", enum: ["running", "drafted", "failed"] } }) })
  status(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) orgId: string,
    @Param("runId", uuidPipe) runId: string) {
    return this.collections.status(request.headers, orgId, runId);
  }
}
