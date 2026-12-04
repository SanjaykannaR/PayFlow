import { createHash } from "node:crypto";
import { BadRequestException } from "@nestjs/common";
import { parseCsvRows } from "../customers/customer-csv.js";
import { invoiceInput } from "./invoice-input.js";

export const invoiceCsvColumns = [
  "invoiceKey", "customerId", "number", "dueDate", "paymentTermsDays", "gstMode", "notes", "description",
  "quantity", "unitPricePaise", "discountPaise", "gstRateBps", "kind", "taxCode",
] as const;
const headersRequired = ["invoiceKey", "customerId", "description", "quantity", "unitPricePaise"];
const metadata = ["customerId", "number", "dueDate", "paymentTermsDays", "gstMode", "notes"];

function parseWhole(value: string | undefined, field: string, row: number) {
  if (!value) return undefined;
  if (!/^\d+$/.test(value)) throw new BadRequestException(`CSV record ${row}: ${field} must be a whole number`);
  return Number(value);
}

export function parseInvoiceCsv(value: unknown) {
  const rows = parseCsvRows(value);
  const headers = rows.shift()?.map((header) => header.trim()) ?? [];
  const expected = new Set<string>(invoiceCsvColumns);
  if (!headersRequired.every((field) => headers.includes(field)) || new Set(headers).size !== headers.length ||
    headers.some((header) => !expected.has(header))) throw new BadRequestException("Use the invoice CSV template headers");
  if (!rows.length || rows.length > 100) throw new BadRequestException("Include 1 to 100 invoice lines");
  const groups = new Map<string, { record: number; details: Record<string, unknown>; items: Record<string, unknown>[] }>();
  for (const [index, values] of rows.entries()) {
    const record = index + 2;
    if (values.length !== headers.length) throw new BadRequestException(`CSV record ${record} has the wrong number of fields`);
    const row = Object.fromEntries(headers.map((key, column) => [key, values[column].trim() || undefined]));
    if (!row.invoiceKey || row.invoiceKey.length > 48) throw new BadRequestException(`CSV record ${record} requires an invoiceKey`);
    const details = Object.fromEntries(metadata.map((key) =>
      [key, key === "paymentTermsDays" ? parseWhole(row[key], key, record) : row[key]]));
    let group = groups.get(row.invoiceKey);
    if (!group) {
      group = { record, details, items: [] };
      groups.set(row.invoiceKey, group);
    } else if (metadata.some((key) => group!.details[key] !== details[key])) {
      throw new BadRequestException(`CSV record ${record} has different invoice fields for the same invoiceKey`);
    }
    group.items.push({
      description: row.description, quantity: parseWhole(row.quantity, "quantity", record), unitPricePaise: row.unitPricePaise,
      discountPaise: row.discountPaise, gstRateBps: parseWhole(row.gstRateBps, "gstRateBps", record),
      kind: row.kind, taxCode: row.taxCode,
    });
  }
  return [...groups].map(([key, { details, items, record }]) => {
    try {
      const draft = invoiceInput({ ...details, items });
      const sourceHash = createHash("sha256").update("invoice-csv-v1:")
        .update(JSON.stringify([key, draft], (_, field) => typeof field === "bigint" ? String(field) : field)).digest("hex");
      return { draft, sourceHash };
    }
    catch (error) {
      if (error instanceof BadRequestException) throw new BadRequestException(`Invoice starting at CSV record ${record}: ${error.message}`);
      throw error;
    }
  });
}
