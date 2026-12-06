import type { IncomingMessage } from "node:http";
import { Body, Controller, Get, Header, Headers, HttpCode, Module, Param, Post, Query, Req, StreamableFile,
  UploadedFile, UseInterceptors, type DynamicModule } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiBody, ApiConsumes, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiQuery, ApiTags } from "@nestjs/swagger";
import { paymentMethods } from "@payflow/db/schema";
import PDFDocument from "pdfkit";
import { TenantAccess, type Identity } from "../identity/tenant-access.js";
import { documentUploadLimits, invoiceFile } from "../invoices/invoice-records.js";
import { identifier, object, pagination, requiredText, uuidPipe } from "../receivables/input.js";
import { ApiTenantAccess, dateSchema, idSchema, listSchema, positivePaiseSchema, recordSchema, timeSchema } from "../receivables/openapi.js";
import { allocationsInput, directoryInput, paymentInput, paymentSorts, paymentStatuses } from "./payment-input.js";
import { PaymentsService } from "./payments.service.js";

const allocations = { type: "array" as const, maxItems: 100, items: { type: "object" as const,
  required: ["invoiceId", "amountPaise"], properties: { invoiceId: idSchema, amountPaise: positivePaiseSchema } } };
const operationKey = { name: "Idempotency-Key", required: true, schema: { type: "string", format: "uuid" } };
const text = { type: "string" as const };
const nullableText = { ...text, nullable: true };
const paise = { ...text, pattern: "^-?[0-9]+$" };
const count = { type: "integer" as const, minimum: 0 };
const method = { ...text, enum: paymentMethods.slice() };
const evidence = recordSchema({ id: idSchema, name: text, mediaType: text, size: count, createdAt: timeSchema });
const paymentFields = {
  id: idSchema, organizationId: idSchema, customerId: idSchema, customer: text, receivedOn: dateSchema,
  amountPaise: positivePaiseSchema, method, transactionReference: nullableText, recordedBy: nullableText, recordedById: nullableText,
  createdAt: timeSchema, invoiceReferences: { type: "array" as const, items: text }, appliedPaise: paise, unallocatedPaise: paise,
  status: { ...text, enum: paymentStatuses.slice() },
};
const paymentDetailSchema = recordSchema({
  ...paymentFields, organization: text,
  allocations: { type: "array", items: recordSchema({ invoiceId: idSchema, invoiceNumber: text,
    amountPaise: positivePaiseSchema, appliedOn: dateSchema }) },
  evidence: { type: "array", items: evidence },
  reversal: { ...recordSchema({ reason: text, actorId: text, actor: nullableText, createdAt: timeSchema }), nullable: true },
});
const methodLabels: Record<string, string> = {
  bank_transfer: "Bank transfer", upi: "UPI", cash: "Cash", cheque: "Cheque", gateway: "Payment gateway", other: "Other",
};
function csvField(value: unknown) {
  let text = String(value ?? "");
  if (/^[\s]*[=+\-@]|^[\t\r\n]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

function pdfAmount(paise: string) {
  const value = BigInt(paise);
  return "INR " + (value / 100n).toLocaleString("en-IN") + "." + String(value % 100n).padStart(2, "0");
}

@ApiTags("Payments")
@ApiTenantAccess()
@Controller("orgs/:orgId/payments")
class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get()
  @ApiQuery({ name: "limit", required: false, type: Number })
  @ApiQuery({ name: "after", required: false, type: String })
  @ApiQuery({ name: "invoiceId", required: false, type: String })
  @ApiQuery({ name: "customerId", required: false, type: String })
  @ApiQuery({ name: "q", required: false, type: String })
  @ApiQuery({ name: "method", required: false, enum: paymentMethods.slice() })
  @ApiQuery({ name: "status", required: false, enum: paymentStatuses.slice() })
  @ApiQuery({ name: "sort", required: false, enum: paymentSorts.slice() })
  @ApiQuery({ name: "from", required: false, type: String })
  @ApiQuery({ name: "to", required: false, type: String })
  @ApiOkResponse({ schema: listSchema({ ...recordSchema(paymentFields),
    properties: { ...paymentFields, allocatedPaise: positivePaiseSchema } }) })
  list(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Query() query: Record<string, unknown>) {
    return this.payments.list(request.headers, org, directoryInput(query));
  }

  @Get("open-invoices")
  @ApiQuery({ name: "customerId", required: true, type: String })
  @ApiQuery({ name: "limit", required: false, type: Number })
  @ApiQuery({ name: "after", required: false, type: String })
  @ApiOkResponse({ schema: listSchema(recordSchema({ id: idSchema, number: text, balancePaise: positivePaiseSchema })) })
  openInvoices(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string,
    @Query("customerId") customer: unknown, @Query("limit") limit: unknown, @Query("after") after: unknown) {
    const paging = pagination(limit, after);
    return this.payments.openInvoices(request.headers, org, identifier(customer, "customerId"), paging.limit, paging.after);
  }

  @Get("dashboard")
  @ApiOkResponse({ schema: recordSchema({ totalPaise: paise, thisMonthPaise: paise, unallocatedPaise: paise,
    partialInvoices: count, methods: { type: "array", items: recordSchema({ method, amountPaise: paise, count }) },
    months: { type: "array", items: recordSchema({ month: text, amountPaise: paise }) } }) })
  dashboard(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string) {
    return this.payments.dashboard(request.headers, org);
  }

  @Get("export")
  @Header("Cache-Control", "private, no-store")
  async export(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Query() query: Record<string, unknown>) {
    const { items } = await this.payments.list(request.headers, org, { ...directoryInput(query), after: undefined }, true);
    const header = ["Payment ID", "Customer", "Invoice references", "Received on", "Amount (paise)", "Method",
      "Transaction reference", "Allocation status", "Unallocated (paise)", "Recorded by"];
    const rows = items.map((item) => [item.id, item.customer, item.invoiceReferences.join(", "), item.receivedOn,
      item.amountPaise, methodLabels[item.method], item.transactionReference, item.status, item.unallocatedPaise, item.recordedBy ?? item.recordedById]);
    const csv = [header, ...rows].map((row) => row.map(csvField).join(",")).join("\r\n") + "\r\n";
    return new StreamableFile(Buffer.from(csv), { type: "text/csv; charset=utf-8", disposition: 'attachment; filename="payflow-payments.csv"' });
  }

  @Get(":paymentId")
  @ApiOkResponse({ schema: paymentDetailSchema })
  get(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("paymentId", uuidPipe) id: string) {
    return this.payments.get(request.headers, org, id);
  }

  @Post("record")
  @ApiHeader(operationKey)
  @ApiCreatedResponse({ schema: paymentDetailSchema })
  @ApiBody({ schema: { type: "object", required: ["receivedOn", "amountPaise"], additionalProperties: false,
    properties: { customerId: idSchema, receivedOn: dateSchema, amountPaise: positivePaiseSchema, allocations,
      method: { type: "string", enum: paymentMethods.slice() }, transactionReference: { type: "string", maxLength: 160 } } } })
  record(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Headers("idempotency-key") key: unknown, @Body() body: unknown) {
    return this.payments.record(request.headers, org, paymentInput(body, key));
  }

  @Post(":paymentId/allocate")
  @HttpCode(200)
  @ApiHeader(operationKey)
  @ApiOkResponse({ schema: paymentDetailSchema })
  @ApiBody({ schema: { type: "object", required: ["allocations"], properties: { allocations: { ...allocations, minItems: 1 } } } })
  allocate(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("paymentId", uuidPipe) id: string,
    @Headers("idempotency-key") key: unknown, @Body() body: unknown) {
    return this.payments.change(request.headers, org, id, identifier(key, "Idempotency-Key"),
      { kind: "allocate", allocations: allocationsInput(object(body, ["allocations"]).allocations) });
  }

  @Post(":paymentId/reverse")
  @HttpCode(202)
  @ApiHeader(operationKey)
  @ApiBody({ schema: { type: "object", required: ["reason"], properties: { reason: { type: "string", minLength: 1, maxLength: 500 } } } })
  reverse(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("paymentId", uuidPipe) id: string,
    @Headers("idempotency-key") key: unknown, @Body() body: unknown) {
    return this.payments.requestReversal(request.headers, org, id, identifier(key, "Idempotency-Key"),
      requiredText(object(body, ["reason"]).reason, "Reversal reason", 500));
  }

  @Post(":paymentId/evidence")
  @UseInterceptors(FileInterceptor("file", documentUploadLimits))
  @ApiConsumes("multipart/form-data")
  @ApiCreatedResponse({ schema: evidence })
  @ApiBody({ schema: { type: "object", required: ["file"], properties: { file: { type: "string", format: "binary" } } } })
  attach(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("paymentId", uuidPipe) id: string,
    @UploadedFile() file: { originalname: string; buffer: Buffer } | undefined) {
    return this.payments.attach(request.headers, org, id, invoiceFile(file));
  }

  @Get(":paymentId/evidence/:evidenceId")
  @Header("Cache-Control", "private, no-store")
  @Header("X-Content-Type-Options", "nosniff")
  async download(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("paymentId", uuidPipe) id: string,
    @Param("evidenceId", uuidPipe) fileId: string) {
    const file = await this.payments.download(request.headers, org, id, fileId);
    return new StreamableFile(file.content, { type: file.mediaType, disposition: 'attachment; filename="' + file.name + '"' });
  }

  @Get(":paymentId/receipt")
  @Header("Cache-Control", "private, no-store")
  @Header("X-Content-Type-Options", "nosniff")
  async receipt(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("paymentId", uuidPipe) id: string) {
    const payment = await this.payments.get(request.headers, org, id);
    const pdf = new PDFDocument({ size: "A4", margin: 54, info: { Title: "PayFlow payment receipt " + id } });
    pdf.fontSize(24).fillColor("#51329b").text(payment.reversal ? "Reversed payment receipt" : "Payment receipt");
    pdf.moveDown().fontSize(11).fillColor("#221a37");
    for (const line of [payment.organization, "Customer: " + payment.customer, "Payment ID: " + id,
      "Date received: " + payment.receivedOn, "Amount: " + pdfAmount(payment.amountPaise),
      "Method: " + methodLabels[payment.method], "Reference: " + (payment.transactionReference ?? "—"),
      "Recorded by: " + (payment.recordedBy ?? payment.recordedById ?? "—")]) pdf.text(line);
    if (payment.reversal) pdf.moveDown().text("Reversed on " + new Date(payment.reversal.createdAt).toISOString().slice(0, 10));
    pdf.moveDown().text(payment.reversal ? "Original invoice allocations" : "Invoice allocations");
    for (const row of payment.allocations) pdf.text(row.invoiceNumber + "  " + pdfAmount(row.amountPaise) + "  " + row.appliedOn);
    if (!payment.reversal) pdf.moveDown().text("Unallocated credit: " + pdfAmount(payment.unallocatedPaise));
    pdf.end();
    return new StreamableFile(pdf, { type: "application/pdf", disposition: 'attachment; filename="payment-' + id + '.pdf"' });
  }
}

@Module({ controllers: [PaymentsController] })
export class PaymentsModule {
  static register(identity: Identity): DynamicModule {
    return { module: PaymentsModule,
      providers: [{ provide: PaymentsService, useValue: new PaymentsService(new TenantAccess(identity)) }] };
  }
}
