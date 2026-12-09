import { applyDecorators } from "@nestjs/common";
import { ApiBadRequestResponse, ApiCookieAuth, ApiForbiddenResponse, ApiNotFoundResponse, ApiUnauthorizedResponse } from "@nestjs/swagger";

export const idSchema = { type: "string", format: "uuid" };
export const dateSchema = { type: "string", format: "date" };
export const timeSchema = { type: "string", format: "date-time" };
export const textSchema = { type: "string" };
export const paiseSchema = { type: "string", pattern: "^(0|[1-9][0-9]{0,14})$" };
export const positivePaiseSchema = { type: "string", pattern: "^[1-9][0-9]{0,14}$" };

export function recordSchema<T extends Record<string, object>>(properties: T) {
  return { type: "object", required: Object.keys(properties), properties };
}

export function listSchema(item: object) {
  return recordSchema({ items: { type: "array", items: item }, nextCursor: { ...idSchema, nullable: true } });
}

export function ApiTenantAccess() {
  return applyDecorators(
    ApiCookieAuth(),
    ApiBadRequestResponse({ description: "Invalid path, filter, or request body." }),
    ApiUnauthorizedResponse({ description: "A PayFlow session is required." }),
    ApiForbiddenResponse({ description: "Membership, role, or trusted origin is required." }),
    ApiNotFoundResponse({ description: "The requested record does not exist in this organization." }),
  );
}
