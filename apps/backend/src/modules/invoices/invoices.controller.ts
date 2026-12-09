import type { IncomingMessage } from "node:http";
import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Req } from "@nestjs/common";
import { ApiBody, ApiConflictResponse, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from "@nestjs/swagger";
import { pagination, uuidPipe } from "../receivables/input.js";
import { ApiTenantAccess, dateSchema, idSchema, listSchema, paiseSchema, positivePaiseSchema, recordSchema, textSchema, timeSchema } from "../receivables/openapi.js";
import { invoiceInput } from "./invoice-input.js";
import { InvoicesService } from "./invoices.service.js";

const lineFields = { description: { type: "string", maxLength: 240 },
  quantity: { type: "integer", minimum: 1, maximum: 100000 }, unitPricePaise: positivePaiseSchema };
const draftSchema = {
  type: "object", required: ["customerId", "number", "dueDate", "items"], additionalProperties: false,
  properties: {
    customerId: { type: "string", format: "uuid" }, number: { type: "string", maxLength: 48 },
    dueDate: { type: "string", format: "date" },
    items: { type: "array", minItems: 1, maxItems: 100, items: {
      type: "object", required: ["description", "quantity", "unitPricePaise"], additionalProperties: false,
      properties: lineFields,
    } },
  },
};
const invoiceFields = { id: idSchema, organizationId: idSchema, customerId: idSchema, number: textSchema,
  status: { type: "string", enum: ["draft", "issued"] }, dueDate: dateSchema, totalPaise: positivePaiseSchema,
  balancePaise: paiseSchema, issuedAt: { ...timeSchema, nullable: true }, createdAt: timeSchema, updatedAt: timeSchema };
const invoiceDetail = recordSchema({ ...invoiceFields, items: { type: "array",
  items: recordSchema({ ...lineFields, position: { type: "integer" }, totalPaise: positivePaiseSchema }) } });

@ApiTags("Invoices")
@ApiTenantAccess()
@Controller("orgs/:orgId/invoices")
export class InvoicesController {
  constructor(private readonly invoices: InvoicesService) {}

  @Get()
  @ApiQuery({ name: "limit", required: false, schema: { type: "integer", minimum: 1, maximum: 100, default: 25 } })
  @ApiQuery({ name: "after", required: false, schema: { type: "string", format: "uuid" } })
  @ApiOkResponse({ schema: listSchema(recordSchema({ ...invoiceFields, customerName: textSchema,
    hasActiveDispute: { type: "boolean" } })) })
  list(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) orgId: string,
    @Query("limit") rawLimit?: unknown, @Query("after") rawAfter?: unknown) {
    const { limit, after } = pagination(rawLimit, rawAfter);
    return this.invoices.list(request.headers, orgId, limit, after);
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
