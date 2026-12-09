import type { IncomingMessage } from "node:http";
import { BadRequestException, Body, Controller, Get, HttpCode, Module, Param, Post, Query, Req, type DynamicModule } from "@nestjs/common";
import { ApiBody, ApiConflictResponse, ApiCreatedResponse, ApiOkResponse, ApiQuery, ApiTags } from "@nestjs/swagger";
import { TenantAccess, type Identity } from "../identity/tenant-access.js";
import { identifier, object, pagination, requiredText, uuidPipe } from "../receivables/input.js";
import { ApiTenantAccess, idSchema, listSchema, recordSchema, textSchema, timeSchema } from "../receivables/openapi.js";
import { DisputesService } from "./disputes.service.js";

const state = { type: "string", enum: ["open", "in_review", "resolved", "rejected"] };
const disputeFields = { id: idSchema, organizationId: idSchema, invoiceId: idSchema, reason: textSchema,
  status: state, createdAt: timeSchema, updatedAt: timeSchema };
const disputeDetail = recordSchema({ ...disputeFields, history: { type: "array", items: recordSchema({
  organizationId: idSchema, disputeId: idSchema, sequence: { type: "integer" }, actorId: textSchema,
  fromStatus: { ...state, nullable: true }, toStatus: state, note: { ...textSchema, nullable: true }, createdAt: timeSchema,
}) } });

@ApiTags("Disputes")
@ApiTenantAccess()
@Controller("orgs/:orgId/disputes")
class DisputesController {
  constructor(private readonly disputes: DisputesService) {}

  @Get()
  @ApiQuery({ name: "invoiceId", required: false, type: String })
  @ApiQuery({ name: "limit", required: false, type: Number })
  @ApiQuery({ name: "after", required: false, type: String })
  @ApiOkResponse({ schema: listSchema(recordSchema(disputeFields)) })
  list(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) orgId: string,
    @Query("limit") rawLimit?: unknown, @Query("after") rawAfter?: unknown, @Query("invoiceId") rawInvoice?: unknown) {
    const { limit, after } = pagination(rawLimit, rawAfter);
    return this.disputes.list(request.headers, orgId, limit, after,
      rawInvoice === undefined ? undefined : identifier(rawInvoice, "invoiceId"));
  }

  @Get(":disputeId")
  @ApiOkResponse({ schema: disputeDetail })
  get(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) orgId: string,
    @Param("disputeId", uuidPipe) disputeId: string) {
    return this.disputes.get(request.headers, orgId, disputeId);
  }

  @Post()
  @ApiCreatedResponse({ schema: disputeDetail })
  @ApiConflictResponse({ description: "The invoice is a draft, paid, or already has an active dispute." })
  @ApiBody({ schema: { type: "object", required: ["invoiceId", "reason"], additionalProperties: false,
    properties: { invoiceId: { type: "string", format: "uuid" }, reason: { type: "string", maxLength: 1000 } } } })
  open(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) orgId: string, @Body() body: unknown) {
    const value = object(body, ["invoiceId", "reason"]);
    return this.disputes.open(request.headers, orgId, identifier(value.invoiceId, "invoiceId"),
      requiredText(value.reason, "Reason", 1000));
  }

  @Post(":disputeId/transition")
  @HttpCode(200)
  @ApiOkResponse({ schema: disputeDetail })
  @ApiConflictResponse({ description: "The dispute cannot move to the requested status." })
  @ApiBody({ schema: { type: "object", required: ["status", "note"], additionalProperties: false,
    properties: { status: { type: "string", enum: ["in_review", "resolved", "rejected"] },
      note: { type: "string", maxLength: 1000 } } } })
  transition(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) orgId: string,
    @Param("disputeId", uuidPipe) disputeId: string, @Body() body: unknown) {
    const { status, note } = object(body, ["status", "note"]);
    if (status !== "in_review" && status !== "resolved" && status !== "rejected") {
      throw new BadRequestException("Enter a valid target status");
    }
    return this.disputes.transition(request.headers, orgId, disputeId, status, requiredText(note, "Note", 1000));
  }
}

@Module({ controllers: [DisputesController] })
export class DisputesModule {
  static register(identity: Identity): DynamicModule {
    return { module: DisputesModule,
      providers: [{ provide: DisputesService, useValue: new DisputesService(new TenantAccess(identity)) }] };
  }
}
