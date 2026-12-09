import type { IncomingMessage } from "node:http";
import { BadRequestException, Body, Controller, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req } from "@nestjs/common";
import {
  ApiBadRequestResponse, ApiBody, ApiCookieAuth, ApiCreatedResponse, ApiForbiddenResponse, ApiNotFoundResponse,
  ApiOkResponse, ApiOperation, ApiQuery, ApiTags, ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { directoryInput, nullableText, parseContact, parseCustomerInput, profileInput } from "./customer-input.js";
import { CustomersService } from "./customers.service.js";
import { parseCustomerCsv } from "./customer-csv.js";
import { amount, calendarDate, object, requiredText } from "../receivables/input.js";

const uuid = { type: "string", format: "uuid" } as const;
const dateTime = { type: "string", format: "date-time" } as const;
const fields = {
  name: { type: "string", minLength: 1, maxLength: 160 },
  email: { type: "string", format: "email", maxLength: 254, nullable: true },
  companyName: { type: "string", maxLength: 160, nullable: true },
  contactPerson: { type: "string", maxLength: 160, nullable: true },
  phone: { type: "string", maxLength: 32, nullable: true },
  gstin: { type: "string", maxLength: 15, nullable: true },
  billingAddress: { type: "string", maxLength: 650, nullable: true },
  paymentTermsDays: { type: "integer", minimum: 0, maximum: 365, nullable: true },
  creditLimitPaise: { type: "string", pattern: "^[1-9][0-9]{0,14}$", nullable: true },
  collectionPreference: { type: "string", enum: ["email", "paused"] },
  category: { type: "string", enum: ["standard", "priority", "strategic"] },
};
const customer = {
  type: "object",
  required: ["id", "organizationId", "name", "email", "createdAt", "updatedAt"],
  properties: { ...fields, id: uuid, organizationId: uuid, createdAt: dateTime, updatedAt: dateTime },
};

@ApiTags("Customers")
@ApiCookieAuth()
@ApiBadRequestResponse({ description: "Invalid request fields, UUID, or pagination." })
@ApiUnauthorizedResponse({ description: "A valid PayFlow session is required." })
@ApiForbiddenResponse({ description: "Membership, role, or trusted origin is required." })
@Controller("orgs/:orgId/customers")
export class CustomersController {
  constructor(private readonly customers: CustomersService) {}

  @Get("directory")
  @ApiOperation({ summary: "Search and filter the Customer 360 directory" })
  directory(@Req() req: IncomingMessage, @Param("orgId", ParseUUIDPipe) org: string, @Query() query: unknown) {
    return this.customers.directory(req.headers, org, directoryInput(query));
  }

  @Get("directory.csv")
  @Header("Content-Type", "text/csv; charset=utf-8")
  @Header("Content-Disposition", 'attachment; filename="payflow-customers.csv"')
  @Header("Cache-Control", "private, no-store")
  export(@Req() req: IncomingMessage, @Param("orgId", ParseUUIDPipe) org: string, @Query() query: unknown) {
    return this.customers.export(req.headers, org, directoryInput(query));
  }

  @Post("import")
  @ApiOperation({ summary: "Import an atomic batch of customer records from CSV" })
  import(@Req() req: IncomingMessage, @Param("orgId", ParseUUIDPipe) org: string, @Body() body: unknown) {
    return this.customers.import(req.headers, org, parseCustomerCsv(object(body, ["csv"]).csv));
  }

  @Get(":customerId/profile")
  @ApiOperation({ summary: "Read an organization-scoped Customer 360 profile tab" })
  profile(@Req() req: IncomingMessage, @Param("orgId", ParseUUIDPipe) org: string,
    @Param("customerId", ParseUUIDPipe) id: string, @Query() query: unknown) {
    return this.customers.profile(req.headers, org, id, profileInput(query));
  }

  @Post(":customerId/lifecycle")
  @HttpCode(200)
  lifecycle(@Req() req: IncomingMessage, @Param("orgId", ParseUUIDPipe) org: string,
    @Param("customerId", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { status } = object(body, ["status"]);
    if (status !== "active" && status !== "archived") throw new BadRequestException("Choose active or archived status");
    return this.customers.lifecycle(req.headers, org, id, status === "archived");
  }

  @Post(":customerId/contacts")
  createContact(@Req() req: IncomingMessage, @Param("orgId", ParseUUIDPipe) org: string,
    @Param("customerId", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.customers.contact(req.headers, org, id, parseContact(body));
  }

  @Patch(":customerId/contacts/:contactId")
  updateContact(@Req() req: IncomingMessage, @Param("orgId", ParseUUIDPipe) org: string,
    @Param("customerId", ParseUUIDPipe) id: string, @Param("contactId", ParseUUIDPipe) contact: string, @Body() body: unknown) {
    return this.customers.contact(req.headers, org, id, parseContact(body), contact);
  }

  @Delete(":customerId/contacts/:contactId")
  @HttpCode(204)
  async removeContact(@Req() req: IncomingMessage, @Param("orgId", ParseUUIDPipe) org: string,
    @Param("customerId", ParseUUIDPipe) id: string, @Param("contactId", ParseUUIDPipe) contact: string) {
    await this.customers.contact(req.headers, org, id, null, contact);
  }

  @Post(":customerId/notes")
  note(@Req() req: IncomingMessage, @Param("orgId", ParseUUIDPipe) org: string,
    @Param("customerId", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.customers.note(req.headers, org, id, requiredText(object(body, ["body"]).body, "Note", 2000));
  }

  @Post(":customerId/promises")
  recordPromise(@Req() req: IncomingMessage, @Param("orgId", ParseUUIDPipe) org: string,
    @Param("customerId", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const data = object(body, ["dueDate", "amountPaise", "note"]);
    return this.customers.promise(req.headers, org, id, {
      dueDate: calendarDate(data.dueDate, "Promise date"), amountPaise: amount(data.amountPaise, "Promised amount"),
      note: nullableText(data.note ?? null, "Promise note", 500),
    });
  }

  @Patch(":customerId/promises/:promiseId")
  resolvePromise(@Req() req: IncomingMessage, @Param("orgId", ParseUUIDPipe) org: string,
    @Param("customerId", ParseUUIDPipe) id: string, @Param("promiseId", ParseUUIDPipe) promise: string, @Body() body: unknown) {
    const { status } = object(body, ["status"]);
    if (status !== "kept" && status !== "cancelled") throw new BadRequestException("Choose kept or cancelled");
    return this.customers.resolvePromise(req.headers, org, id, promise, status);
  }

  @Get()
  @ApiOperation({ summary: "List customers in an organization", description: "Any current member can read." })
  @ApiQuery({ name: "limit", required: false, schema: { type: "integer", minimum: 1, maximum: 100, default: 25 } })
  @ApiQuery({ name: "after", required: false, schema: uuid })
  @ApiOkResponse({ schema: {
    type: "object",
    required: ["items", "nextCursor"],
    properties: { items: { type: "array", items: customer }, nextCursor: { ...uuid, nullable: true } },
  } })
  async list(
    @Req() request: IncomingMessage,
    @Param("orgId", ParseUUIDPipe) orgId: string,
    @Query("limit") rawLimit?: unknown,
    @Query("after", new ParseUUIDPipe({ optional: true })) after?: string,
  ) {
    if (rawLimit !== undefined && (typeof rawLimit !== "string" || !/^[1-9][0-9]{0,2}$/.test(rawLimit) || Number(rawLimit) > 100)) {
      throw new BadRequestException("Limit must be an integer from 1 to 100");
    }
    return this.customers.list(request.headers, orgId, rawLimit === undefined ? 25 : Number(rawLimit), after);
  }

  @Post()
  @ApiOperation({ summary: "Create a customer", description: "Requires an owner or admin. Each successful request creates a customer." })
  @ApiBody({ schema: { type: "object", required: ["name"], additionalProperties: false, properties: fields } })
  @ApiCreatedResponse({ schema: customer })
  create(@Req() request: IncomingMessage, @Param("orgId", ParseUUIDPipe) orgId: string, @Body() body: unknown) {
    return this.customers.create(request.headers, orgId, parseCustomerInput(body, "create"));
  }

  @Get(":customerId")
  @ApiOperation({ summary: "Read a customer", description: "Any current member can read." })
  @ApiOkResponse({ schema: customer })
  @ApiNotFoundResponse({ description: "The customer does not exist in this organization." })
  get(@Req() request: IncomingMessage, @Param("orgId", ParseUUIDPipe) orgId: string,
    @Param("customerId", ParseUUIDPipe) id: string) {
    return this.customers.get(request.headers, orgId, id);
  }

  @Patch(":customerId")
  @ApiOperation({ summary: "Edit a customer", description: "Requires an owner or admin. Set email to null to clear it." })
  @ApiBody({ schema: { type: "object", minProperties: 1, additionalProperties: false, properties: fields } })
  @ApiOkResponse({ schema: customer })
  @ApiNotFoundResponse({ description: "The customer does not exist in this organization." })
  update(@Req() request: IncomingMessage, @Param("orgId", ParseUUIDPipe) orgId: string,
    @Param("customerId", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.customers.update(request.headers, orgId, id, parseCustomerInput(body, "update"));
  }
}
