import type { IncomingMessage } from "node:http";
import { BadRequestException, Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req } from "@nestjs/common";
import {
  ApiBadRequestResponse, ApiBody, ApiCookieAuth, ApiCreatedResponse, ApiForbiddenResponse, ApiNotFoundResponse,
  ApiOkResponse, ApiOperation, ApiQuery, ApiTags, ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { parseCustomerInput } from "./customer-input.js";
import { CustomersService } from "./customers.service.js";

const uuid = { type: "string", format: "uuid" } as const;
const dateTime = { type: "string", format: "date-time" } as const;
const fields = {
  name: { type: "string", minLength: 1, maxLength: 160 },
  email: { type: "string", format: "email", maxLength: 254, nullable: true },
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
