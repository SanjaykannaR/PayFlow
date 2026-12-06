import type { IncomingMessage } from "node:http";
import { BadRequestException, Body, Controller, Get, Header, Headers, HttpCode, Module, Param, Post, Query, Req, type DynamicModule } from "@nestjs/common";
import { ApiBody, ApiHeader, ApiQuery, ApiTags } from "@nestjs/swagger";
import { approvalStatuses, approvalTypes } from "@payflow/db/schema";
import type { Identity } from "../identity/tenant-access.js";
import { identifier, pagination, uuidPipe } from "../receivables/input.js";
import { ApiTenantAccess, idSchema } from "../receivables/openapi.js";
import { proposalInput, type ApprovalType } from "./approval-capture.js";
import { ApprovalService, decisionInput } from "./approval-service.js";

const keyHeader = { name: "Idempotency-Key", required: true, schema: idSchema };

@ApiTags("Approval Center")
@ApiTenantAccess()
@Controller("orgs/:orgId/approval-requests")
class ApprovalController {
  constructor(private readonly service: ApprovalService) {}

  @Get()
  @Header("Cache-Control", "private, no-store")
  @ApiQuery({ name: "status", required: false, enum: approvalStatuses.slice() })
  @ApiQuery({ name: "type", required: false, enum: approvalTypes.slice() })
  @ApiQuery({ name: "after", required: false, type: String })
  @ApiQuery({ name: "limit", required: false, type: Number })
  list(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string,
    @Query("status") status?: typeof approvalStatuses[number], @Query("type") type?: ApprovalType,
    @Query("limit") limit?: unknown, @Query("after") after?: unknown) {
    if ((status !== undefined && !approvalStatuses.includes(status)) || (type !== undefined && !approvalTypes.includes(type))) {
      throw new BadRequestException("Choose valid approval filters");
    }
    const paging = pagination(limit, after);
    return this.service.list(request.headers, org, paging.limit, paging.after, status, type);
  }

  @Get("pending-count")
  @Header("Cache-Control", "private, no-store")
  pending(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string) {
    return this.service.pending(request.headers, org);
  }

  @Get("approvers")
  @Header("Cache-Control", "private, no-store")
  approvers(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string) {
    return this.service.approvers(request.headers, org);
  }

  @Get(":requestId")
  @Header("Cache-Control", "private, no-store")
  get(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("requestId", uuidPipe) id: string) {
    return this.service.get(request.headers, org, id);
  }

  @Post()
  @ApiHeader(keyHeader)
  @ApiBody({ schema: { type: "object", required: ["type", "resourceId"], properties: {
    type: { type: "string", enum: approvalTypes.slice() }, resourceId: idSchema, reason: { type: "string" },
    operation: { type: "string", enum: ["confirm", "unmatch"] }, suggestionId: { type: "string" },
  } } })
  create(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Headers("idempotency-key") key: unknown, @Body() raw: unknown) {
    return this.service.create(request.headers, org, identifier(key, "Idempotency-Key"), proposalInput(raw));
  }

  @Post(":requestId/decision")
  @HttpCode(200)
  @ApiHeader(keyHeader)
  @ApiBody({ schema: { type: "object", required: ["kind", "version"], properties: {
    kind: { type: "string", enum: ["approve", "edit_approve", "reject", "request_changes", "resubmit", "reassign", "cancel", "expire"] },
    version: { type: "integer", minimum: 1 }, reason: { type: "string" }, assignee: { type: "string" },
    subject: { type: "string" }, body: { type: "string" },
  } } })
  decision(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("requestId", uuidPipe) id: string,
    @Headers("idempotency-key") key: unknown, @Body() raw: unknown) {
    return this.service.decide(request.headers, org, id, identifier(key, "Idempotency-Key"), decisionInput(raw));
  }
}

@Module({ controllers: [ApprovalController] })
export class ApprovalModule {
  static register(identity: Identity): DynamicModule {
    return { module: ApprovalModule, providers: [{ provide: ApprovalService, useValue: new ApprovalService(identity) }] };
  }
}
