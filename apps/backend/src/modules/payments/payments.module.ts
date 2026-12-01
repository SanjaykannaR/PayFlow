import type { IncomingMessage } from "node:http";
import { Body, Controller, Get, Headers, Module, Param, Post, Query, Req, type DynamicModule } from "@nestjs/common";
import { ApiBody, ApiConflictResponse, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from "@nestjs/swagger";
import { TenantAccess, type Identity } from "../identity/tenant-access.js";
import { identifier, pagination, uuidPipe } from "../receivables/input.js";
import { ApiTenantAccess, dateSchema, idSchema, listSchema, positivePaiseSchema, recordSchema, timeSchema } from "../receivables/openapi.js";
import { paymentInput } from "./payment-input.js";
import { PaymentsService } from "./payments.service.js";

const allocationFields = { invoiceId: idSchema, amountPaise: positivePaiseSchema };
const paymentFields = { id: idSchema, organizationId: idSchema, receivedOn: dateSchema,
  amountPaise: positivePaiseSchema, createdAt: timeSchema };
const paymentDetail = recordSchema({ ...paymentFields, allocations: { type: "array", items: recordSchema(allocationFields) } });

@ApiTags("Payments")
@ApiTenantAccess()
@Controller("orgs/:orgId/payments")
class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get()
  @ApiQuery({ name: "limit", required: false, type: Number })
  @ApiQuery({ name: "after", required: false, type: String })
  @ApiQuery({ name: "invoiceId", required: false, type: String })
  @ApiOkResponse({ schema: listSchema(recordSchema(paymentFields)) })
  list(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) orgId: string,
    @Query("limit") rawLimit?: unknown, @Query("after") rawAfter?: unknown, @Query("invoiceId") rawInvoice?: unknown) {
    const { limit, after } = pagination(rawLimit, rawAfter);
    return this.payments.list(request.headers, orgId, limit, after,
      rawInvoice === undefined ? undefined : identifier(rawInvoice, "invoiceId"));
  }

  @Get(":paymentId")
  @ApiOkResponse({ schema: paymentDetail })
  get(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) orgId: string,
    @Param("paymentId", uuidPipe) paymentId: string) {
    return this.payments.get(request.headers, orgId, paymentId);
  }

  @Post("record")
  @ApiOperation({ summary: "Record a payment and allocate it to issued invoices", description: "Owner or admin only. Matching replays return the recorded payment." })
  @ApiHeader({ name: "Idempotency-Key", required: true, schema: { type: "string", format: "uuid" } })
  @ApiCreatedResponse({ schema: paymentDetail })
  @ApiConflictResponse({ description: "Conflicting replay, draft invoice, mixed customers, or overpayment." })
  @ApiBody({ schema: {
    type: "object", required: ["receivedOn", "amountPaise", "allocations"], additionalProperties: false,
    properties: { receivedOn: dateSchema, amountPaise: positivePaiseSchema,
      allocations: { type: "array", minItems: 1, maxItems: 100, items: {
        type: "object", required: ["invoiceId", "amountPaise"], additionalProperties: false,
        properties: allocationFields,
      } } },
  } })
  record(@Req() request: IncomingMessage, @Param("orgId", uuidPipe) orgId: string,
    @Headers("idempotency-key") idempotencyKey: unknown, @Body() body: unknown) {
    return this.payments.record(request.headers, orgId, paymentInput(body, idempotencyKey));
  }
}

@Module({ controllers: [PaymentsController] })
export class PaymentsModule {
  static register(identity: Identity): DynamicModule {
    return { module: PaymentsModule,
      providers: [{ provide: PaymentsService, useValue: new PaymentsService(new TenantAccess(identity)) }] };
  }
}
