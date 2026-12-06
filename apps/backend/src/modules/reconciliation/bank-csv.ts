import { createHash } from "node:crypto";
import { BadRequestException } from "@nestjs/common";
import { parseCsvRows } from "../customers/customer-csv.js";
import { calendarDate, maxPaise, object, requiredText } from "../receivables/input.js";

type Upload = { buffer: Buffer };
const columns = ["date", "amount", "description", "reference", "direction", "credit", "debit"] as const;
type DateFormat = "iso" | "dmy" | "mdy";
export const bankUploadLimits = { limits: { fileSize: 60_000, files: 1, fields: 1, fieldSize: 8_000 } };
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function bankCsv(file: Upload | undefined) {
  let decoded: string;
  try {
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(file?.buffer);
  } catch {
    throw new BadRequestException("Use UTF-8 encoding for the bank statement");
  }
  const rows = parseCsvRows(decoded);
  const headers = rows.shift()?.map((value) => value.trim()) ?? [];
  if (headers.length < 2 || headers.length > 80 || new Set(headers).size !== headers.length ||
    headers.some((header) => !header || header.length > 120 || header.includes("\0"))) {
    throw new BadRequestException("Use two to eighty unique CSV column headers");
  }
  if (!rows.length || rows.length > 500) throw new BadRequestException("Include 1 to 500 bank transaction rows");
  return { headers, rows, fileHash: digest([headers, rows]) };
}

function parseMapping(raw: unknown, headers: string[]): { source: string; dateFormat: DateFormat; fields: Map<typeof columns[number], number> } {
  let parsed: unknown;
  try { parsed = JSON.parse(typeof raw === "string" ? raw : ""); }
  catch { throw new BadRequestException("Provide valid CSV column mapping"); }
  const value = object(parsed, ["source", "dateFormat", ...columns]);
  const source = requiredText(value.source, "Statement source", 80).toLowerCase();
  const dateFormat = value.dateFormat;
  if (dateFormat !== "iso" && dateFormat !== "dmy" && dateFormat !== "mdy") throw new BadRequestException("Choose a date format");
  const fields = new Map<typeof columns[number], number>();
  for (const name of columns) {
    if (value[name] === undefined && name !== "date") continue;
    const index = typeof value[name] === "string" ? headers.indexOf(value[name]) : -1;
    if (index < 0 || Array.from(fields.values()).includes(index)) throw new BadRequestException("Map distinct CSV columns to the transaction fields");
    fields.set(name, index);
  }
  if (fields.has("amount") ? fields.has("credit") || fields.has("debit")
    : fields.has("direction") || (!fields.has("credit") && !fields.has("debit"))) {
    throw new BadRequestException("Map an amount column or separate credit and debit columns");
  }
  return { source, dateFormat, fields };
}

function postedDate(raw: string, format: DateFormat, today: string) {
  let candidate = raw;
  if (format !== "iso") {
    const match = /^(\d{1,2})([/\-])(\d{1,2})\2(\d{4})$/.exec(raw);
    if (!match) throw new BadRequestException("Date does not match the selected format");
    const [, first, , second, year] = match;
    const [day, month] = format === "dmy" ? [first, second] : [second, first];
    candidate = [year, month.padStart(2, "0"), day.padStart(2, "0")].join("-");
  }
  const result = calendarDate(candidate, "Transaction date");
  if (result > today) throw new BadRequestException("Transaction date is in the future");
  return result;
}

function statementAmount(raw: string, direction: string, mapped: boolean) {
  const bracketed = /^\([^()]+\)$/.test(raw);
  const signed = bracketed ? "-" + raw.slice(1, -1) : raw;
  // Require valid INR digit grouping before stripping separators.
  const match = /^([+-]?)(?:(?:₹|INR)\s*)?(\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})(?:\.(\d{1,2}))?$/i.exec(signed);
  if (!match || match[2].replaceAll(",", "").length > 13) throw new BadRequestException("Enter a valid INR amount with at most two decimal places");
  const magnitude = BigInt(match[2].replaceAll(",", "")) * 100n + BigInt((match[3] ?? "").padEnd(2, "0"));
  if (magnitude === 0n || magnitude > maxPaise) throw new BadRequestException("Amount must be nonzero and within the supported paise limit");
  if (!mapped) return match[1] === "-" ? -magnitude : magnitude;
  const marker = direction.toLowerCase();
  if (marker === "debit" || marker === "dr") return -magnitude;
  if ((marker === "credit" || marker === "cr") && match[1] !== "-") return magnitude;
  throw new BadRequestException("Direction must be credit/CR or debit/DR and agree with a negative sign");
}

function splitAmount(credit: string, debit: string) {
  const parse = (value: string) => !value || /^0+(?:.0{1,2})?$/.test(value) ? 0n : statementAmount(value, "", false);
  const incoming = parse(credit);
  const outgoing = parse(debit);
  if (incoming < 0n || outgoing < 0n || (incoming > 0n) === (outgoing > 0n)) {
    throw new BadRequestException("Enter a positive amount in either the credit or the debit column");
  }
  return incoming - outgoing;
}

export type BankRow = { rowNumber: number; postedOn: string; amountPaise: bigint;
  reference: string | null; description: string; fingerprint: string };

export function normalizeStatement(csv: ReturnType<typeof bankCsv>, mapping: unknown, today = new Date().toISOString().slice(0, 10)) {
  const { source, dateFormat, fields } = parseMapping(mapping, csv.headers);
  const rows: BankRow[] = [];
  const errors: { rowNumber: number; message: string }[] = [];
  for (const [index, values] of csv.rows.entries()) {
    const rowNumber = index + 2;
    try {
      if (values.length !== csv.headers.length) throw new BadRequestException("Wrong number of CSV columns");
      const cell = (key: typeof columns[number]) => values[fields.get(key) ?? -1]?.trim() ?? "";
      const postedOn = postedDate(cell("date"), dateFormat, today);
      const amountPaise = fields.has("amount") ? statementAmount(cell("amount"), cell("direction"), fields.has("direction"))
        : splitAmount(cell("credit"), cell("debit"));
      const reference = cell("reference") ? requiredText(cell("reference"), "Reference", 160) : null;
      const description = cell("description") ? requiredText(cell("description"), "Description", 600) : "";
      const identity = reference ? ["reference", reference.toLowerCase()] : ["description", description.toLowerCase().replace(/\s+/g, " ")];
      rows.push({ rowNumber, postedOn, amountPaise, reference, description,
        fingerprint: digest([postedOn, String(amountPaise), identity]) });
    } catch (error) {
      if (!(error instanceof BadRequestException)) throw error;
      errors.push({ rowNumber, message: error.message });
    }
  }
  return { source, fileHash: csv.fileHash, rows, errors };
}
