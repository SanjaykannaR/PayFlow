import type { IncomingMessage } from "node:http";
import { BadRequestException, Body, Controller, Get, Headers, HttpCode, Module, Param, Post, Query, Req,
  UploadedFile, UseInterceptors, type DynamicModule } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiBody, ApiConsumes, ApiHeader, ApiOperation, ApiQuery, ApiTags } from "@nestjs/swagger";
import { bankStatuses } from "@payflow/db/schema";
import { TenantAccess, type Identity } from "../identity/tenant-access.js";
import { identifier, pagination, requiredText, uuidPipe } from "../receivables/input.js";
import { ApiTenantAccess, idSchema, positivePaiseSchema } from "../receivables/openapi.js";
import { bankCsv, bankUploadLimits, normalizeStatement } from "./bank-csv.js";
import { reconciliationAction, ReconciliationService } from "./reconciliation.service.js";

type Upload = { buffer: Buffer };
const fileSchema = { type: "string" as const, format: "binary" };
const mappedStatement = { schema: { type: "object" as const, required: ["file", "mapping"], properties: {
  file: fileSchema, mapping: { type: "string" as const, description: "JSON column name mapping and source label" },
} } };

@ApiTags("Reconciliation")
@ApiTenantAccess()
@Controller("orgs/:orgId/reconciliation")
class ReconciliationController {
  constructor(private readonly service: ReconciliationService) {}

  @Post("inspect")
  @HttpCode(200)
  @ApiConsumes("multipart/form-data")
  @ApiBody({ schema: { type: "object", required: ["file"], properties: { file: fileSchema } } })
  @UseInterceptors(FileInterceptor("file", bankUploadLimits))
  inspect(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @UploadedFile() file: Upload | undefined) {
    return this.service.inspect(request.headers, org, () => bankCsv(file));
  }

  @Post("preview")
  @HttpCode(200)
  @ApiConsumes("multipart/form-data")
  @ApiBody(mappedStatement)
  @UseInterceptors(FileInterceptor("file", bankUploadLimits))
  preview(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string,
    @UploadedFile() file: Upload | undefined, @Body("mapping") mapping: unknown) {
    return this.service.preview(request.headers, org, () => normalizeStatement(bankCsv(file), mapping));
  }

  @Post("imports")
  @ApiConsumes("multipart/form-data")
  @ApiBody(mappedStatement)
  @UseInterceptors(FileInterceptor("file", bankUploadLimits))
  import(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string,
    @UploadedFile() file: Upload | undefined, @Body("mapping") mapping: unknown) {
    return this.service.import(request.headers, org, () => normalizeStatement(bankCsv(file), mapping));
  }

  @Get("dashboard")
  dashboard(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string) {
    return this.service.dashboard(request.headers, org);
  }

  @Get("transactions")
  @ApiQuery({ name: "status", required: false, enum: bankStatuses.slice() })
  @ApiQuery({ name: "after", required: false, type: String })
  @ApiQuery({ name: "limit", required: false, type: Number })
  @ApiQuery({ name: "q", required: false, type: String })
  list(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Query("status") status?: typeof bankStatuses[number],
    @Query("q") q?: unknown, @Query("limit") limit?: unknown, @Query("after") after?: unknown) {
    if (status !== undefined && !bankStatuses.includes(status)) throw new BadRequestException("Choose a transaction status");
    const cursor = pagination(limit, after);
    return this.service.list(request.headers, org, cursor.limit, cursor.after, status, q === undefined ? undefined : requiredText(q, "Search", 160));
  }

  @Get("transactions/:transactionId")
  @ApiQuery({ name: "before", required: false, type: Number })
  get(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("transactionId", uuidPipe) id: string,
    @Query("before") before?: unknown) {
    if (before !== undefined && (typeof before !== "string" || !/^[1-9]\d{0,9}$/.test(before) || Number(before) > 2147483647)) {
      throw new BadRequestException("Choose a valid history cursor");
    }
    return this.service.get(request.headers, org, id, before === undefined ? undefined : Number(before));
  }

  @Get("transactions/:transactionId/targets")
  @ApiQuery({ name: "kind", enum: ["invoice", "payment"] })
  @ApiQuery({ name: "after", required: false, type: String })
  @ApiQuery({ name: "limit", required: false, type: Number })
  @ApiQuery({ name: "q", required: false, type: String })
  targets(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("transactionId", uuidPipe) id: string,
    @Query("kind") kind: unknown, @Query("q") q?: unknown, @Query("limit") limit?: unknown, @Query("after") after?: unknown) {
    if (kind !== "invoice" && kind !== "payment") throw new BadRequestException("Choose invoices or payments");
    const cursor = pagination(limit, after);
    return this.service.targets(request.headers, org, id, kind, q === undefined ? undefined : requiredText(q, "Search", 160), cursor.limit, cursor.after);
  }

  @Post("transactions/:transactionId/actions")
  @HttpCode(200)
  @ApiOperation({ summary: "Confirm, link, allocate, reject, unmatch, exclude, restore, or add a note" })
  @ApiHeader({ name: "Idempotency-Key", required: true, schema: idSchema })
  @ApiBody({ schema: { type: "object", required: ["kind"], properties: {
    kind: { type: "string", enum: ["confirm", "link", "allocate", "reject", "unmatch", "exclude", "restore", "note"] },
    suggestionId: { type: "string", pattern: "^[a-f0-9]{64}$" }, paymentId: idSchema, note: { type: "string", maxLength: 500 },
    allocations: { type: "array", minItems: 1, maxItems: 100, items: { type: "object", required: ["invoiceId", "amountPaise"],
      properties: { invoiceId: idSchema, amountPaise: positivePaiseSchema } } },
  } } })
  change(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("transactionId", uuidPipe) id: string,
    @Headers("idempotency-key") key: unknown, @Body() body: unknown) {
    return this.service.change(request.headers, org, id, identifier(key, "Idempotency-Key"), reconciliationAction(body));
  }
}

@Module({ controllers: [ReconciliationController] })
export class ReconciliationModule {
  static register(identity: Identity): DynamicModule {
    return { module: ReconciliationModule,
      providers: [{ provide: ReconciliationService, useValue: new ReconciliationService(new TenantAccess(identity)) }] };
  }
}
