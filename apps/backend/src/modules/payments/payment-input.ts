import { createHash } from "node:crypto";
import { BadRequestException } from "@nestjs/common";
import { paymentMethods } from "@payflow/db/schema";
import { amount, calendarDate, identifier, object, pagination, requiredText } from "../receivables/input.js";

export const paymentStatuses = ["unallocated", "partially_allocated", "allocated", "reversed"] as const;
export const paymentSorts = ["id", "newest", "oldest", "amount_desc", "amount_asc"] as const;

export function paymentHash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function choice<T extends string>(value: unknown, options: readonly T[], field: string): T {
  if (!options.includes(value as T)) throw new BadRequestException("Invalid " + field);
  return value as T;
}

export function allocationsInput(raw: unknown, min = 1) {
  if (!Array.isArray(raw) || raw.length < min || raw.length > 100) {
    throw new BadRequestException("Enter " + min + " to 100 payment allocations");
  }
  const allocations = raw.map((entry: unknown) => {
    const allocation = object(entry, ["invoiceId", "amountPaise"]);
    return { invoiceId: identifier(allocation.invoiceId, "invoiceId"), amountPaise: amount(allocation.amountPaise, "amountPaise") };
  }).sort((a, b) => a.invoiceId.localeCompare(b.invoiceId));
  if (new Set(allocations.map(({ invoiceId }) => invoiceId)).size !== allocations.length) {
    throw new BadRequestException("Use each invoice only once per operation");
  }
  return allocations;
}

export const allocationTotal = (entries: ReturnType<typeof allocationsInput>) =>
  entries.reduce((sum, entry) => sum + entry.amountPaise, 0n);
export const allocationPayload = (entries: ReturnType<typeof allocationsInput>) =>
  entries.map(({ invoiceId, amountPaise }) => [invoiceId, String(amountPaise)]);

export function paymentInput(body: unknown, key: unknown) {
  const value = object(body, ["customerId", "receivedOn", "amountPaise", "allocations", "method", "transactionReference"]);
  const idempotencyKey = identifier(key, "Idempotency-Key");
  const receivedOn = calendarDate(value.receivedOn, "receivedOn");
  const amountPaise = amount(value.amountPaise, "amountPaise");
  const customerId = value.customerId === undefined ? undefined : identifier(value.customerId, "customerId");
  const method = value.method === undefined && !customerId ? "other" : choice(value.method, paymentMethods, "payment method");
  const transactionReference = value.transactionReference === undefined ? null
    : requiredText(value.transactionReference, "Transaction reference", 160);
  if (!transactionReference && method !== "cash" && method !== "other") {
    throw new BadRequestException("Transaction reference is required for this payment method");
  }
  const allocations = allocationsInput(value.allocations === undefined ? [] : value.allocations, customerId ? 0 : 1);
  const total = allocationTotal(allocations);
  if (!customerId && total !== amountPaise) throw new BadRequestException("Allocations must sum to the payment amount");
  if (total > amountPaise) throw new BadRequestException("Allocations exceed the payment amount");
  // Preserve hashes for pre-expansion invoice-only retries.
  const original = [receivedOn, String(amountPaise), allocationPayload(allocations)];
  const requestHash = paymentHash(!customerId && value.method === undefined && !transactionReference
    ? original : [...original, customerId ?? null, method, transactionReference]);
  return { receivedOn, amountPaise, customerId, method, transactionReference, allocations, idempotencyKey, requestHash };
}

export function directoryInput(query: Record<string, unknown>) {
  const from = query.from === undefined ? undefined : calendarDate(query.from, "From");
  const to = query.to === undefined ? undefined : calendarDate(query.to, "To");
  if (from && to && from > to) throw new BadRequestException("From must precede To");
  return {
    ...pagination(query.limit, query.after), from, to,
    invoiceId: query.invoiceId === undefined ? undefined : identifier(query.invoiceId, "invoiceId"),
    customerId: query.customerId === undefined ? undefined : identifier(query.customerId, "customerId"),
    q: query.q === undefined || query.q === "" ? undefined : requiredText(query.q, "Search", 160),
    method: query.method === undefined ? undefined : choice(query.method, paymentMethods, "method"),
    status: query.status === undefined ? undefined : choice(query.status, paymentStatuses, "allocation status"),
    sort: query.sort === undefined ? "id" as const : choice(query.sort, paymentSorts, "sort"),
  };
}
