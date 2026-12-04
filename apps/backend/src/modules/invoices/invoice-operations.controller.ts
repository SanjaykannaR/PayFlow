import type { IncomingMessage } from "node:http";
import { BadRequestException, Body, Controller, Get, Header, Headers, HttpCode, Param, Post, Put, Query, Req,
  StreamableFile, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiTags } from "@nestjs/swagger";
import { amount, calendarDate, identifier, object, pagination, requiredText, uuidPipe } from "../receivables/input.js";
import { ApiTenantAccess } from "../receivables/openapi.js";
import { invoiceInput, nonnegativePaise } from "./invoice-input.js";
import { InvoicesService } from "./invoices.service.js";
import { InvoiceRecords, documentUploadLimits, invoiceFile } from "./invoice-records.js";
import { InvoiceExtraction } from "./invoice-extraction.js";
import { InvoiceRecurrence } from "./invoice-recurrence.js";
import { parseInvoiceCsv } from "./invoice-csv.js";
import { invoicePdf } from "./invoice-pdf.js";

type Upload = { originalname: string; buffer: Buffer };

@ApiTags("Invoices")
@ApiTenantAccess()
@Controller("orgs/:orgId/invoices")
export class InvoiceOperationsController {
  constructor(private readonly invoices: InvoicesService, private readonly records: InvoiceRecords,
    private readonly extraction: InvoiceExtraction, private readonly recurrence: InvoiceRecurrence) {}

  @Post("import")
  import(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Body() raw: unknown) {
    return this.invoices.import(request.headers, org, parseInvoiceCsv(object(raw, ["csv"]).csv));
  }

  @Post("extract")
  @UseInterceptors(FileInterceptor("file", documentUploadLimits))
  extract(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string,
    @UploadedFile() source: Upload | undefined, @Body("consent") consent: unknown) {
    return this.extraction.extract(request.headers, org, invoiceFile(source), consent);
  }

  @Post("verified-extraction")
  @UseInterceptors(FileInterceptor("file", documentUploadLimits))
  saveExtracted(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string,
    @UploadedFile() source: Upload | undefined, @Body("review") review: unknown) {
    return this.extraction.save(request.headers, org, invoiceFile(source), review);
  }

  @Post("with-document")
  @UseInterceptors(FileInterceptor("file", documentUploadLimits))
  createWithDocument(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string,
    @UploadedFile() source: Upload | undefined, @Body("draft") raw: unknown) {
    if (typeof raw !== "string") throw new BadRequestException("Enter invoice fields");
    let body: unknown;
    try { body = JSON.parse(raw); } catch { throw new BadRequestException("Provide valid invoice fields"); }
    return this.records.createWithFile(request.headers, org, invoiceInput(body), invoiceFile(source));
  }

  @Post(":invoiceId/close")
  @HttpCode(200)
  close(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("invoiceId", uuidPipe) id: string, @Body() raw: unknown) {
    const { status, reason } = object(raw, ["status", "reason"]);
    if (status !== "cancelled" && status !== "written_off") throw new BadRequestException("Choose cancellation or write-off");
    return this.records.close(request.headers, org, id, status, requiredText(reason, "Reason", 500));
  }

  @Post(":invoiceId/credit-notes")
  credit(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("invoiceId", uuidPipe) id: string,
    @Headers("idempotency-key") key: unknown, @Body() raw: unknown) {
    const data = object(raw, ["amountPaise", "taxPaise", "reason"]);
    return this.records.credit(request.headers, org, id, identifier(key, "Idempotency-Key"), {
      amountPaise: amount(data.amountPaise, "Credit amount"), taxPaise: nonnegativePaise(data.taxPaise, "Credit tax"),
      reason: requiredText(data.reason, "Credit reason", 500),
    });
  }

  @Post(":invoiceId/documents")
  @UseInterceptors(FileInterceptor("file", documentUploadLimits))
  attach(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string,
    @Param("invoiceId", uuidPipe) id: string, @UploadedFile() file: Upload | undefined) {
    return this.records.attach(request.headers, org, id, invoiceFile(file));
  }

  @Get(":invoiceId/documents/:documentId")
  @Header("Cache-Control", "private, no-store")
  @Header("X-Content-Type-Options", "nosniff")
  async download(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string,
    @Param("invoiceId", uuidPipe) id: string, @Param("documentId", uuidPipe) doc: string) {
    const file = await this.records.download(request.headers, org, id, doc);
    return new StreamableFile(file.content, { type: file.mediaType, disposition: `attachment; filename="${file.name}"` });
  }

  @Get(":invoiceId/pdf")
  @Header("Cache-Control", "private, no-store")
  @Header("X-Content-Type-Options", "nosniff")
  async pdf(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string,
    @Param("invoiceId", uuidPipe) id: string, @Query("download") download: unknown) {
    const invoice = await this.invoices.pdfData(request.headers, org, id);
    const file = `invoice-${invoice.number.replace(/[^A-Za-z0-9._-]/g, "_")}.pdf`;
    return new StreamableFile(await invoicePdf(invoice), {
      type: "application/pdf", disposition: `${download === "1" ? "attachment" : "inline"}; filename="${file}"`,
    });
  }

  @Get(":invoiceId/activity")
  activity(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("invoiceId", uuidPipe) id: string,
    @Query("limit") rawLimit: unknown, @Query("after") rawAfter: unknown) {
    const { limit, after } = pagination(rawLimit, rawAfter);
    return this.records.activity(request.headers, org, id, limit, after);
  }

  @Get(":invoiceId/recurrence")
  getRecurrence(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string, @Param("invoiceId", uuidPipe) id: string) {
    return this.recurrence.get(request.headers, org, id);
  }

  @Put(":invoiceId/recurrence")
  configure(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) org: string,
    @Param("invoiceId", uuidPipe) id: string, @Body() body: unknown) {
    const { frequencyMonths, nextRunOn, active } = object(body, ["frequencyMonths", "nextRunOn", "active"]);
    if ((frequencyMonths !== 1 && frequencyMonths !== 3 && frequencyMonths !== 12) || typeof active !== "boolean") {
      throw new BadRequestException("Choose monthly, quarterly, or annual recurrence and an active status");
    }
    return this.recurrence.configure(request.headers, org, id, { frequencyMonths, nextRunOn: calendarDate(nextRunOn, "Next run"), active });
  }
}
