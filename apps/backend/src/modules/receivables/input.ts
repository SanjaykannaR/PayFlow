import { BadRequestException, ParseUUIDPipe } from "@nestjs/common";

export const uuidPipe = new ParseUUIDPipe();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const maxPaise = 999_999_999_999_999n;

export function object(value: unknown, fields: string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
    Object.keys(value).some((key) => !fields.includes(key))) {
    throw new BadRequestException("Unexpected request fields");
  }
  return value as Record<string, unknown>;
}

export function requiredText(value: unknown, field: string, max: number) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || text.length > max || text.includes("\0")) {
    throw new BadRequestException(`${field} must contain 1 to ${max} characters`);
  }
  return text;
}

export function identifier(value: unknown, field: string) {
  if (typeof value !== "string" || !uuid.test(value)) throw new BadRequestException(`${field} must be a UUID`);
  return value.toLowerCase();
}

export function calendarDate(value: unknown, field: string) {
  if (typeof value !== "string" || !/^[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}$/.test(value)) {
    throw new BadRequestException(`${field} must be a calendar date`);
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new BadRequestException(`${field} must be a calendar date`);
  }
  return value;
}

export function amount(value: unknown, field: string) {
  if (typeof value !== "string" || !/^[1-9][0-9]{0,14}$/.test(value)) {
    throw new BadRequestException(`${field} must be a positive decimal string in paise`);
  }
  return BigInt(value);
}

export function pagination(rawLimit: unknown, after: unknown) {
  if (rawLimit !== undefined && (typeof rawLimit !== "string" ||
    !/^[1-9][0-9]{0,2}$/.test(rawLimit) || Number(rawLimit) > 100)) {
    throw new BadRequestException("Limit must be an integer from 1 to 100");
  }
  return { limit: rawLimit === undefined ? 25 : Number(rawLimit), after: after === undefined ? undefined : identifier(after, "after") };
}

export function page<T extends { id: string }>(rows: T[], limit: number) {
  return { items: rows.slice(0, limit), nextCursor: rows.length > limit ? rows[limit - 1].id : null };
}
