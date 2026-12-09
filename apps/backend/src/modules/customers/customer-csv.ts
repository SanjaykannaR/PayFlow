import { BadRequestException } from "@nestjs/common";
import { customerFields, parseCustomerInput } from "./customer-input.js";

export const directoryMetrics = ["status", "risk", "outstandingPaise", "overduePaise", "lastPaymentDate"] as const;

export function parseCsvRows(value: unknown) {
  if (typeof value !== "string" || Buffer.byteLength(value, "utf8") > 60_000) {
    throw new BadRequestException("Upload a CSV file up to 60 KB");
  }
  const csv = value.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let state: "plain" | "quoted" | "closed" = "plain";
  const finishCell = () => { row.push(cell); cell = ""; state = "plain"; };
  const finishRow = () => {
    finishCell();
    if (row.some((part) => part.trim() !== "")) rows.push(row);
    row = [];
  };
  for (let index = 0; index < csv.length; index++) {
    const char = csv[index];
    if (state === "quoted") {
      if (char !== '"') cell += char;
      else if (csv[index + 1] === '"') { cell += '"'; index++; }
      else state = "closed";
    } else if (char === ",") finishCell();
    else if (char === "\r" || char === "\n") {
      if (char === "\r" && csv[index + 1] === "\n") index++;
      finishRow();
    } else if (state === "plain" && char === '"' && !cell) state = "quoted";
    else if (state === "closed" || char === '"') throw new BadRequestException("Malformed CSV quoting");
    else cell += char;
  }
  if (state === "quoted") throw new BadRequestException("An open CSV quote was found");
  finishRow();
  return rows;
}

export function parseCustomerCsv(value: unknown) {
  const rows = parseCsvRows(value);
  const headers = rows.shift()?.map((field) => field.trim()) ?? [];
  const writable = new Set<string>(customerFields);
  const allowed = new Set<string>([...customerFields, ...directoryMetrics]);
  if (!headers.includes("name") || new Set(headers).size !== headers.length || headers.some((field) => !allowed.has(field))) {
    throw new BadRequestException("CSV headers must include name and use the fields in the import template");
  }
  if (!rows.length || rows.length > 200) throw new BadRequestException("Include 1 to 200 customer rows");
  return rows.map((values, index) => {
    const rowNumber = index + 2;
    if (values.length !== headers.length) throw new BadRequestException(`CSV record ${rowNumber} has the wrong number of fields`);
    try {
      const fields = Object.fromEntries(headers.flatMap((field, column) => {
        if (!writable.has(field)) return [];
        const raw = values[column].trim();
        const text = /^'[=+@\-\t\r\n]/.test(raw) ? raw.slice(1) : raw;
        if (field === "paymentTermsDays" && text && !/^\d{1,3}$/.test(text)) {
          throw new BadRequestException("Payment terms must be whole days");
        }
        return [[field, field === "paymentTermsDays" && text ? Number(text) : text || null]];
      }));
      if (!fields.collectionPreference) delete fields.collectionPreference;
      if (!fields.category) delete fields.category;
      return { rowNumber, data: parseCustomerInput(fields, "create") };
    } catch (error) {
      if (error instanceof BadRequestException) throw new BadRequestException(`CSV record ${rowNumber}: ${error.message}`);
      throw error;
    }
  });
}

export function csvLine(fields: readonly unknown[]) {
  return fields.map((field) => {
    const value = String(field ?? "");
    const safe = /^[\t\n\r ]*[=+@\-]|^[\t\n\r]/.test(value) ? `'${value}` : value;
    return `"${safe.replaceAll('"', '""')}"`;
  }).join(",");
}
