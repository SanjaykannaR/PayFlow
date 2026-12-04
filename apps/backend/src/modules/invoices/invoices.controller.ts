import type { IncomingMessage } from "node:http";
import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Req } from "@nestjs/common";
import { ApiBody, ApiConflictResponse, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from "@nestjs/swagger";
import { pagination, uuidPipe } from "../receivables/input.js";
import { ApiTenantAccess, dateSchema, idSchema, listSchema, paiseSchema, positivePaiseSchema, recordSchema, textSchema, timeSchema } from "../receivables/openapi.js";
import { directorySorts, directoryStates, gstModes, invoiceDirectory, invoiceInput } from "./invoice-input.js";
import { InvoicesService } from "./invoices.service.js";

const lineFields = { description: { type: "string", maxLength: 240 },
  quantity: { type: "integer", minimum: 1, maximum: 100000 }, unitPricePaise: positivePaiseSchema,
  discountPaise: paiseSchema, gstRateBps: { type: "integer", minimum: 0, maximum: 4000 },
  kind: { type: "string", enum: ["product", "service"] }, taxCode: { type: "string", nullable: true } };
const draftSchema = {
  type: "object", required: ["customerId", "items"], additionalProperties: false,
  properties: {
    customerId: { type: "string", format: "uuid" }, number: { type: "string", maxLength: 48 },
    dueDate: { ...dateSchema, nullable: true }, paymentTermsDays: { type: "integer", minimum: 0, maximum: 365, nullable: true },
    gstMode: { type: "string", enum: [...gstModes] }, notes: { type: "string", nullable: true },
    sellerGstin: { type: "string", nullable: true }, sellerAddress: { type: "string", nullable: true },
    placeOfSupply: { type: "string", nullable: true },
    items: { type: "array", minItems: 1, maxItems: 100, items: {
      type: "object", required: ["description", "quantity", "unitPricePaise"], additionalProperties: false,
      properties: lineFields,
    } },
  },
};
const invoiceFields = { id: idSchema, organizationId: idSchema, customerId: idSchema, number: textSchema,
  status: { type: "string", enum: ["draft", "issued", "cancelled", "written_off"] }, dueDate: dateSchema, totalPaise: positivePaiseSchema,
  balancePaise: paiseSchema, taxPaise: paiseSchema, discountPaise: paiseSchema,
  issuedAt: { ...timeSchema, nullable: true }, closedAt: { ...timeSchema, nullable: true }, createdAt: timeSchema, updatedAt: timeSchema };
const positionFields = { paidPaise: paiseSchema, creditPaise: paiseSchema, writeOffPaise: paiseSchema,
  paymentStatus: { type: "string", enum: ["not_applicable", "unpaid", "partially_paid", "paid"] },
  overdue: { type: "boolean" }, daysOverdue: { type: "integer", minimum: 0 },
  hasActiveDispute: { type: "boolean" }, disputeStatus: { type: "string", enum: ["open", "in_review"], nullable: true },
  risk: { ...recordSchema({ score: { type: "integer" }, level: textSchema, reasons: { type: "array", items: textSchema } }), nullable: true },
};
const invoiceDetail = recordSchema({ ...invoiceFields, ...positionFields,
  items: { type: "array", items: recordSchema({ ...lineFields, position: { type: "integer" },
    totalPaise: positivePaiseSchema, taxPaise: paiseSchema }) },
  documents: { type: "array", items: recordSchema({ id: idSchema, name: textSchema, mediaType: textSchema,
    size: { type: "integer" }, createdAt: timeSchema }) },
  credits: { type: "array", items: recordSchema({ id: idSchema, number: textSchema, amountPaise: positivePaiseSchema,
    taxPaise: paiseSchema, reason: textSchema, createdAt: timeSchema }) },
});

@ApiTags("Invoices")
@ApiTenantAccess()
@Controller("orgs/:orgId/invoices")
export class InvoicesController {
  constructor(private readonly invoices: InvoicesService) {}

  @Get()
  @ApiQuery({ name: "limit", required: false, schema: { type: "integer", minimum: 1, maximum: 100, default: 25 } })
  @ApiQuery({ name: "after", required: false, schema: { type: "string", format: "uuid" } })
  @ApiQuery({ name: "q", required: false, schema: { type: "string", maxLength: 100 } })
  @ApiQuery({ name: "status", required: false, schema: { type: "string", enum: [...directoryStates] } })
  @ApiQuery({ name: "sort", required: false, schema: { type: "string", enum: [...directorySorts] } })
  @ApiOkResponse({ schema: listSchema(recordSchema({ ...invoiceFields, ...positionFields, customerName: textSchema })) })
  list(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) orgId: string,
    @Query("limit") rawLimit: unknown, @Query("after") rawAfter: unknown,
    @Query("q") q: unknown, @Query("status") status: unknown, @Query("sort") sort: unknown) {
    const { limit, after } = pagination(rawLimit, rawAfter);
    return this.invoices.list(request.headers, orgId, limit, after, invoiceDirectory(q, status, sort));
  }

  @Get(":invoiceId")
  @ApiOkResponse({ schema: invoiceDetail })
  get(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) orgId: string,
    @Param("invoiceId", uuidPipe) invoiceId: string) {
    return this.invoices.get(request.headers, orgId, invoiceId);
  }

  @Post()
  @ApiBody({ schema: draftSchema })
  @ApiCreatedResponse({ schema: invoiceDetail })
  @ApiConflictResponse({ description: "Invoice number is already used in the organization." })
  create(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) orgId: string, @Body() body: unknown) {
    return this.invoices.save(request.headers, orgId, invoiceInput(body));
  }

  @Patch(":invoiceId")
  @ApiBody({ schema: draftSchema })
  @ApiOkResponse({ schema: invoiceDetail })
  @ApiConflictResponse({ description: "The number is already used or the invoice has been issued." })
  update(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) orgId: string,
    @Param("invoiceId", uuidPipe) invoiceId: string, @Body() body: unknown) {
    return this.invoices.save(request.headers, orgId, invoiceInput(body), invoiceId);
  }

  @Post(":invoiceId/issue")
  @HttpCode(200)
  @ApiOperation({ summary: "Issue a draft invoice", description: "Owner or admin only. Repeating issuance returns the issued invoice." })
  @ApiOkResponse({ schema: recordSchema(invoiceFields) })
  issue(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) orgId: string,
    @Param("invoiceId", uuidPipe) invoiceId: string) {
    return this.invoices.issue(request.headers, orgId, invoiceId);
  }
}
