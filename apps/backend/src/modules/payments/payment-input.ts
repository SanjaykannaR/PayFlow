import { createHash } from "node:crypto";
import { BadRequestException } from "@nestjs/common";
import { amount, calendarDate, identifier, object } from "../receivables/input.js";

export function paymentInput(body: unknown, key: unknown) {
  const value = object(body, ["receivedOn", "amountPaise", "allocations"]);
  const idempotencyKey = identifier(key, "Idempotency-Key");
  const receivedOn = calendarDate(value.receivedOn, "receivedOn");
  const amountPaise = amount(value.amountPaise, "amountPaise");
  if (!Array.isArray(value.allocations) || value.allocations.length < 1 || value.allocations.length > 100) {
    throw new BadRequestException("Enter 1 to 100 payment allocations");
  }
  const allocations = value.allocations.map((raw: unknown) => {
    const allocation = object(raw, ["invoiceId", "amountPaise"]);
    return { invoiceId: identifier(allocation.invoiceId, "invoiceId"), amountPaise: amount(allocation.amountPaise, "amountPaise") };
  }).sort((left, right) => left.invoiceId < right.invoiceId ? -1 : Number(left.invoiceId !== right.invoiceId));
  if (new Set(allocations.map(({ invoiceId }) => invoiceId)).size !== allocations.length) {
    throw new BadRequestException("Use each invoice only once per payment");
  }
  if (allocations.reduce((sum, allocation) => sum + allocation.amountPaise, 0n) !== amountPaise) {
    throw new BadRequestException("Allocations must sum to the payment amount");
  }
  const requestHash = createHash("sha256").update(JSON.stringify([
    receivedOn, String(amountPaise), allocations.map((entry) => [entry.invoiceId, String(entry.amountPaise)]),
  ])).digest("hex");
  return { receivedOn, amountPaise, allocations, idempotencyKey, requestHash };
}
