import type { IncomingMessage } from "node:http";
import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Req } from "@nestjs/common";
import { ApiBody, ApiConflictResponse, ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from "@nestjs/swagger";
import { deliveryStatuses } from "@payflow/db/schema";
import { identifier, object, pagination, uuidPipe } from "../receivables/input.js";
import { ApiTenantAccess, idSchema, listSchema, recordSchema } from "../receivables/openapi.js";
import { reminderContent, reminderRevision } from "./reminder-input.js";
import { RemindersService } from "./reminders.service.js";

const revision = { type: "integer", minimum: 1, maximum: 2_147_483_647 };
const content = { subject: { type: "string", minLength: 1, maxLength: 200 },
  body: { type: "string", minLength: 1, maxLength: 4000 } };
const draft = recordSchema({ id: idSchema, invoiceId: idSchema, runId: idSchema, revision, ...content,
  approvalId: { ...idSchema, nullable: true }, deliveryId: { ...idSchema, nullable: true },
  deliveryStatus: { type: "string", enum: [...deliveryStatuses], nullable: true },
  recipient: { type: "string", format: "email" }, status: { type: "string", enum: ["draft", "approved", "needs_revision", "settled"] } });

@ApiTags("Collections")
@ApiTenantAccess()
@Controller("orgs/:orgId/reminder-drafts")
export class RemindersController {
  constructor(private readonly reminders: RemindersService) {}

  @Get()
  @ApiQuery({ name: "limit", required: false, schema: { type: "integer", minimum: 1, maximum: 100, default: 25 } })
  @ApiQuery({ name: "after", required: false, schema: idSchema })
  @ApiQuery({ name: "invoiceId", required: false, schema: idSchema })
  @ApiOkResponse({ schema: listSchema(draft) })
  list(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) orgId: string,
    @Query("limit") rawLimit?: unknown, @Query("after") rawAfter?: unknown, @Query("invoiceId") rawInvoiceId?: unknown) {
    const { limit, after } = pagination(rawLimit, rawAfter);
    const invoiceId = rawInvoiceId === undefined ? undefined : identifier(rawInvoiceId, "invoiceId");
    return this.reminders.list(request.headers, orgId, limit, after, invoiceId);
  }

  @Get("pending-count")
  @ApiOperation({ summary: "Count eligible drafts awaiting an owner or admin's approval" })
  @ApiOkResponse({ schema: recordSchema({ count: { type: "integer", minimum: 0 } }) })
  pendingCount(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) orgId: string) {
    return this.reminders.pendingCount(request.headers, orgId);
  }

  @Get(":draftId")
  @ApiOkResponse({ schema: draft })
  get(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) orgId: string,
    @Param("draftId", uuidPipe) id: string) {
    return this.reminders.get(request.headers, orgId, id);
  }

  @Patch(":draftId")
  @ApiBody({ schema: { ...recordSchema({ revision, ...content }), additionalProperties: false } })
  @ApiOkResponse({ schema: draft })
  @ApiConflictResponse({ description: "Draft revision changed or the billing email is missing." })
  edit(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) orgId: string,
    @Param("draftId", uuidPipe) id: string, @Body() raw: unknown) {
    const input = object(raw, ["revision", "subject", "body"]);
    return this.reminders.edit(request.headers, orgId, id, reminderRevision(input.revision), reminderContent(input));
  }

  @Post(":draftId/approve")
  @HttpCode(200)
  @ApiBody({ schema: { ...recordSchema({ revision }), additionalProperties: false } })
  @ApiOkResponse({ schema: recordSchema({ approvalId: idSchema, revision }) })
  @ApiConflictResponse({ description: "Revision, recipient, or invoice eligibility changed." })
  approve(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) orgId: string,
    @Param("draftId", uuidPipe) id: string, @Body() raw: unknown) {
    const { revision: input } = object(raw, ["revision"]);
    return this.reminders.approve(request.headers, orgId, id, reminderRevision(input));
  }
}
