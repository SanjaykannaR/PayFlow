import type { IncomingMessage } from "node:http";
import { Body, Controller, Get, Header, HttpCode, Module, Param, Post, Query, Req, StreamableFile,
  UploadedFile, UseInterceptors, type DynamicModule } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiBody, ApiConsumes, ApiQuery, ApiTags } from "@nestjs/swagger";
import { disputeCategories, disputeEvidenceKinds, disputePriorities, disputeStatuses } from "@payflow/db/schema";
import { insightsEnabled } from "../analytics/overview-insights.js";
import { TenantAccess, type Identity } from "../identity/tenant-access.js";
import { documentUploadLimits, invoiceFile } from "../invoices/invoice-records.js";
import { identifier, object, pagination, uuidPipe } from "../receivables/input.js";
import { ApiTenantAccess, idSchema, positivePaiseSchema } from "../receivables/openapi.js";
import { DisputeAssistant } from "./dispute-assistant.js";
import { activityInput, assignmentInput, dashboardInput, draftInput, evidenceInput, openInput, transitionInput, version } from "./dispute-input.js";
import { DisputesService } from "./disputes.service.js";

@ApiTags("Payment Disputes")
@ApiTenantAccess()
@Controller("orgs/:orgId/disputes")
class DisputesController {
  constructor(private readonly disputes: DisputesService, private readonly assistant: DisputeAssistant) {}

  @Get()
  @Header("Cache-Control", "private, no-store")
  @ApiQuery({ name: "invoiceId", required: false, type: String })
  @ApiQuery({ name: "limit", required: false, type: Number })
  @ApiQuery({ name: "after", required: false, type: String })
  list(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string,
    @Query("limit") rawLimit?: unknown, @Query("after") rawAfter?: unknown, @Query("invoiceId") rawInvoice?: unknown) {
    const { limit, after } = pagination(rawLimit, rawAfter);
    return this.disputes.list(req.headers, org, limit, after, rawInvoice === undefined ? undefined : identifier(rawInvoice, "Invoice"));
  }

  @Get("dashboard")
  @Header("Cache-Control", "private, no-store")
  @ApiQuery({ name: "status", required: false, enum: ["active", "all", ...disputeStatuses] })
  @ApiQuery({ name: "category", required: false, enum: disputeCategories.slice() })
  @ApiQuery({ name: "priority", required: false, enum: disputePriorities.slice() })
  @ApiQuery({ name: "search", required: false, type: String })
  @ApiQuery({ name: "after", required: false, type: String })
  @ApiQuery({ name: "limit", required: false, type: Number })
  dashboard(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Query() query: Record<string, unknown>) {
    return this.disputes.dashboard(req.headers, org, dashboardInput(query));
  }

  @Get(":id")
  @Header("Cache-Control", "private, no-store")
  async get(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("id", uuidPipe) id: string,
    @Query("after") after?: unknown) {
    return { ...await this.disputes.get(req.headers, org, id, 30, after === undefined ? undefined : identifier(after, "Timeline cursor")),
      aiEnabled: insightsEnabled() };
  }

  @Post()
  @ApiBody({ schema: { type: "object", required: ["invoiceId", "reason"], properties: {
    invoiceId: idSchema, reason: { type: "string", maxLength: 1000 }, amountPaise: positivePaiseSchema,
    category: { type: "string", enum: disputeCategories.slice() }, priority: { type: "string", enum: disputePriorities.slice() },
    assignee: { type: "string", nullable: true },
  } } })
  open(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Body() body: unknown) {
    return this.disputes.open(req.headers, org, openInput(body));
  }

  @Post(":id/assign")
  @HttpCode(200)
  assign(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("id", uuidPipe) id: string, @Body() body: unknown) {
    return this.disputes.assign(req.headers, org, id, assignmentInput(body));
  }

  @Post(":id/transition")
  @HttpCode(200)
  @ApiBody({ schema: { type: "object", required: ["status", "note"], properties: { status: { type: "string", enum: disputeStatuses.slice() },
    note: { type: "string", maxLength: 1000 }, version: { type: "integer" }, outcome: { type: "string" },
    agreedPaise: { type: "string" }, dueOn: { type: "string", format: "date" },
  } } })
  transition(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("id", uuidPipe) id: string, @Body() body: unknown) {
    return this.disputes.transition(req.headers, org, id, transitionInput(body));
  }

  @Post(":id/activity")
  activity(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("id", uuidPipe) id: string, @Body() body: unknown) {
    return this.disputes.activity(req.headers, org, id, activityInput(body));
  }

  @Post(":id/drafts")
  draft(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("id", uuidPipe) id: string, @Body() body: unknown) {
    return this.disputes.draft(req.headers, org, id, draftInput(body));
  }

  @Post(":id/drafts/:draftId/approve")
  @HttpCode(200)
  approve(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("id", uuidPipe) id: string,
    @Param("draftId", uuidPipe) draftId: string, @Body() body: unknown) {
    return this.disputes.approve(req.headers, org, id, draftId, version(object(body, ["version"]).version));
  }

  @Post(":id/evidence")
  @UseInterceptors(FileInterceptor("file", documentUploadLimits))
  @ApiConsumes("multipart/form-data")
  @ApiBody({ schema: { type: "object", required: ["file", "kind"], properties: {
    file: { type: "string", format: "binary" }, kind: { type: "string", enum: disputeEvidenceKinds.slice() },
    summary: { type: "string", maxLength: 600 },
  } } })
  attach(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("id", uuidPipe) id: string,
    @Body() body: unknown, @UploadedFile() file: Parameters<typeof invoiceFile>[0]) {
    return this.disputes.attach(req.headers, org, id, evidenceInput(body), file);
  }

  @Get(":id/evidence/:document")
  @Header("Cache-Control", "private, no-store")
  @Header("X-Content-Type-Options", "nosniff")
  @Header("Content-Security-Policy", "default-src 'none'; sandbox")
  async download(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("id", uuidPipe) id: string,
    @Param("document", uuidPipe) document: string) {
    const file = await this.disputes.download(req.headers, org, id, document);
    return new StreamableFile(file.content, { type: file.mediaType, disposition: `attachment; filename="${file.name}"` });
  }

  @Post(":id/assistant")
  @HttpCode(200)
  assist(@Req() req: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("id", uuidPipe) id: string, @Body() body: unknown) {
    object(body, []);
    return this.assistant.generate(req.headers, org, id);
  }
}

@Module({ controllers: [DisputesController] })
export class DisputesModule {
  static register(identity: Identity): DynamicModule {
    return { module: DisputesModule, providers: [
      { provide: DisputesService, useValue: new DisputesService(new TenantAccess(identity)) },
      { provide: DisputeAssistant, useValue: new DisputeAssistant(identity) },
    ] };
  }
}
