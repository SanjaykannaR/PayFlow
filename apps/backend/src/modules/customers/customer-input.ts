import { BadRequestException } from "@nestjs/common";
import { amount, object, requiredText } from "../receivables/input.js";

export type CustomerInput = {
  name?: string; email?: string | null; companyName?: string | null; contactPerson?: string | null;
  phone?: string | null; gstin?: string | null; billingAddress?: string | null;
  paymentTermsDays?: number | null; creditLimitPaise?: bigint | null; collectionPreference?: "email" | "paused";
  category?: "standard" | "priority" | "strategic";
};
export type NewCustomer = CustomerInput & { name: string };
export const customerFields = [
  "name", "companyName", "contactPerson", "email", "phone", "gstin", "billingAddress", "paymentTermsDays",
  "creditLimitPaise", "collectionPreference", "category",
] as const;
const emailShape = /^[^\s@\u0000-\u001f]+@[^\s@\u0000-\u001f]+\.[^\s@\u0000-\u001f]+$/u;

export function nullableText(value: unknown, label: string, max: number): string | null {
  return value === null ? null : requiredText(value, label, max);
}

function email(value: unknown) {
  const text = nullableText(value, "Billing email", 254);
  if (text !== null && !emailShape.test(text)) throw new BadRequestException("Enter a valid email address");
  return text;
}

function phone(value: unknown) {
  const text = nullableText(value, "Phone", 32);
  if (text !== null && (!/^\+?[0-9(). -]+$/.test(text) || text.replace(/\D/g, "").length < 7)) {
    throw new BadRequestException("Enter a phone number with at least seven digits");
  }
  return text;
}

function gstin(value: unknown) {
  const text = nullableText(value, "GSTIN", 15)?.toUpperCase() ?? null;
  if (text !== null && !/^(?!00)[0-9]{2}(?:[A-Z]{5}[0-9]{4}[A-Z]|[A-Z]{4}[0-9]{5}[A-Z])[A-Z0-9]{3}$/.test(text)) {
    throw new BadRequestException("Enter a valid 15-character GSTIN");
  }
  return text;
}

export function parseCustomerInput(value: unknown, mode: "create"): NewCustomer;
export function parseCustomerInput(value: unknown, mode: "update"): CustomerInput;
export function parseCustomerInput(value: unknown, mode: "create" | "update"): CustomerInput {
  const fields = object(value, [...customerFields]);
  if (!Object.keys(fields).length) throw new BadRequestException("Provide customer fields");
  const input: CustomerInput = {};
  if (mode === "create" || "name" in fields) input.name = requiredText(fields.name, "Name", 160);
  if ("email" in fields) input.email = email(fields.email);
  if ("phone" in fields) input.phone = phone(fields.phone);
  if ("gstin" in fields) input.gstin = gstin(fields.gstin);
  if ("companyName" in fields) input.companyName = nullableText(fields.companyName, "Company name", 160);
  if ("contactPerson" in fields) input.contactPerson = nullableText(fields.contactPerson, "Contact person", 160);
  if ("billingAddress" in fields) input.billingAddress = nullableText(fields.billingAddress, "Billing address", 650);
  if ("paymentTermsDays" in fields) {
    const days = fields.paymentTermsDays;
    if (days !== null && (typeof days !== "number" || !Number.isInteger(days) || days < 0 || days > 365)) {
      throw new BadRequestException("Payment terms must be between 0 and 365 days");
    }
    input.paymentTermsDays = days;
  }
  if ("creditLimitPaise" in fields) input.creditLimitPaise = fields.creditLimitPaise === null ? null : amount(fields.creditLimitPaise, "Credit limit");
  if ("category" in fields) {
    const { category } = fields;
    if (category !== "standard" && category !== "priority" && category !== "strategic") {
      throw new BadRequestException("Choose a customer category");
    }
    input.category = category;
  }
  if ("collectionPreference" in fields) {
    if (fields.collectionPreference !== "email" && fields.collectionPreference !== "paused") {
      throw new BadRequestException("Choose email collections or paused collections");
    }
    input.collectionPreference = fields.collectionPreference;
  }
  return input;
}

export function parseContact(value: unknown) {
  const fields = object(value, ["name", "email", "phone", "role"]);
  return {
    name: requiredText(fields.name, "Contact name", 160), email: email(fields.email ?? null), phone: phone(fields.phone ?? null),
    role: nullableText(fields.role ?? null, "Contact role", 80),
  };
}

export function pageNumber(value: unknown) {
  if (value !== undefined && (typeof value !== "string" || !/^[1-9][0-9]{0,4}$/.test(value))) {
    throw new BadRequestException("Page must be a positive integer");
  }
  return Number(value ?? 1);
}

function choice<T extends string>(value: unknown, allowed: readonly T[], fallback: T, label: string): T {
  if (value === undefined) return fallback;
  const match = allowed.find((item) => item === value);
  if (!match) throw new BadRequestException(`Invalid ${label}`);
  return match;
}

export function directoryInput(value: unknown) {
  const input = object(value, ["q", "status", "risk", "sort", "direction", "page"]);
  return {
    q: input.q === undefined || input.q === "" ? "" : requiredText(input.q, "Search", 120),
    status: choice(input.status, ["active", "archived", "all"], "active", "customer status"),
    risk: choice(input.risk, ["all", "low", "elevated", "high", "unrated"], "all", "risk filter"),
    sort: choice(input.sort, ["name", "outstanding", "overdue", "last-payment"], "name", "sort field"),
    direction: choice(input.direction, ["asc", "desc"], "asc", "sort direction"),
    page: pageNumber(input.page),
  };
}

export function profileInput(value: unknown) {
  const input = object(value, ["tab", "page"]);
  return {
    tab: choice(input.tab, ["overview", "invoices", "payments", "payment-behavior", "risk-analysis", "communications",
      "payment-promises", "disputes", "documents", "activity-timeline"], "overview", "profile tab"),
    page: pageNumber(input.page),
  };
}
