import { BadRequestException } from "@nestjs/common";
import { amount, calendarDate, identifier, maxPaise, object, requiredText } from "../receivables/input.js";

export const gstModes = ["none", "intra", "union", "inter"] as const;
export const directoryStates = ["draft", "issued", "cancelled", "written_off", "overdue", "disputed", "partially_paid", "paid"] as const;
export const directorySorts = ["newest", "due", "balance"] as const;

export function invoiceDirectory(search: unknown, state: unknown, order: unknown) {
  const q = optionalText(search, "Search", 100);
  const status = directoryStates.find((item) => item === state);
  const sort = directorySorts.find((item) => item === order);
  if ((state !== undefined && !status) || (order !== undefined && !sort)) {
    throw new BadRequestException("Choose an available invoice filter and sort order");
  }
  return { q, status, sort };
}

function optionalText(value: unknown, name: string, length: number) {
  return value == null || value === "" ? null : requiredText(value, name, length);
}

export function nonnegativePaise(value: unknown, field: string) {
  return value === undefined || value === "0" ? 0n : amount(value, field);
}

export function wholeNumber(value: unknown, field: string, minimum: number, maximum: number) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < minimum || value > maximum) {
    throw new BadRequestException(`${field} must be a whole number between ${minimum} and ${maximum}`);
  }
  return value;
}

export function datePlusDays(date: string, days: number) {
  return new Date(Date.parse(date) + 86_400_000 * days).toISOString().slice(0, 10);
}

export function invoiceInput(body: unknown) {
  const value = object(body, ["customerId", "number", "dueDate", "items", "gstMode", "notes", "paymentTermsDays",
    "sellerGstin", "sellerAddress", "placeOfSupply"]);
  const gstMode = value.gstMode === undefined ? "none" : gstModes.find((entry) => entry === value.gstMode);
  if (!gstMode) throw new BadRequestException("Choose a GST treatment");
  if (!Array.isArray(value.items) || value.items.length < 1 || value.items.length > 100) {
    throw new BadRequestException("Enter 1 to 100 invoice lines");
  }
  const items = value.items.map((line: unknown, index: number) => {
    const item = object(line, ["description", "quantity", "unitPricePaise", "kind", "taxCode", "discountPaise", "gstRateBps"]);
    const quantity = wholeNumber(item.quantity, "Quantity", 1, 100_000);
    if (item.kind !== undefined && item.kind !== "product" && item.kind !== "service") {
      throw new BadRequestException("Choose product or service");
    }
    const kind: "product" | "service" = item.kind === "service" ? "service" : "product";
    const taxCode = optionalText(item.taxCode, "HSN/SAC", 8);
    if (taxCode && !/^\d{4,8}$/.test(taxCode)) throw new BadRequestException("HSN/SAC must contain 4 to 8 digits");
    const unitPricePaise = amount(item.unitPricePaise, "unitPricePaise");
    const discountPaise = nonnegativePaise(item.discountPaise, "Discount");
    const gstRateBps = wholeNumber(item.gstRateBps ?? 0, "GST basis points", 0, 4000);
    if (gstMode === "none" && gstRateBps) throw new BadRequestException("Choose the GST treatment for taxable lines");
    const base = BigInt(quantity) * unitPricePaise - discountPaise;
    if (base <= 0n) throw new BadRequestException("Line discount must be less than the line subtotal");
    const taxPaise = (base * BigInt(gstRateBps) + 5000n) / 10_000n;
    return { position: index + 1, description: requiredText(item.description, "Description", 240),
      quantity, unitPricePaise, kind, taxCode, discountPaise, gstRateBps, taxPaise, totalPaise: base + taxPaise };
  });
  const totalPaise = items.reduce((sum, line) => sum + line.totalPaise, 0n);
  if (totalPaise > maxPaise) throw new BadRequestException("Invoice exceeds the maximum total");
  const sellerGstin = optionalText(value.sellerGstin, "Seller GSTIN", 15)?.toUpperCase() ?? null;
  if (sellerGstin && !/^(?!00)\d{2}(?:[A-Z]{5}\d{4}[A-Z]|[A-Z]{4}\d{5}[A-Z])[A-Z0-9]{3}$/.test(sellerGstin)) {
    throw new BadRequestException("Enter a valid 15-character seller GSTIN");
  }
  return {
    customerId: identifier(value.customerId, "customerId"), number: optionalText(value.number, "Number", 48),
    dueDate: value.dueDate == null || value.dueDate === "" ? null : calendarDate(value.dueDate, "dueDate"),
    paymentTermsDays: value.paymentTermsDays == null ? null : wholeNumber(value.paymentTermsDays, "Payment terms", 0, 365),
    notes: optionalText(value.notes, "Notes", 2000), sellerGstin, sellerAddress: optionalText(value.sellerAddress, "Seller address", 650),
    placeOfSupply: optionalText(value.placeOfSupply, "Place of supply", 120), gstMode, items, totalPaise,
    discountPaise: items.reduce((sum, item) => sum + item.discountPaise, 0n),
    taxPaise: items.reduce((sum, item) => sum + item.taxPaise, 0n),
  };
}

export function taxComponents(tax: bigint, mode: typeof gstModes[number]) {
  if (mode === "inter") return { igst: tax, cgst: 0n, local: 0n };
  const cgst = tax / 2n;
  return { igst: 0n, cgst, local: tax - cgst };
}
