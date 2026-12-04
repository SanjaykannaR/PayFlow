import { BadRequestException } from "@nestjs/common";
import { calendarDate, identifier, object } from "../receivables/input.js";
import { daysBetween } from "./receivables-summary.js";

export const forecastDays = [7, 30, 60, 90] as const;
export const overviewPageSize = 25;
export type Period = { from: string; to: string };

function shift(date: string, days: number) {
  return new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
}

export function overviewRange(query: unknown, today = new Date().toISOString().slice(0, 10)) {
  const input = object(query, ["from", "to", "view", "page"]);
  const period = input.from === undefined && input.to === undefined
    ? { from: shift(today, -29), to: today }
    : { from: calendarDate(input.from, "from"), to: calendarDate(input.to, "to") };
  const length = daysBetween(period.from, period.to) + 1;
  if (length < 1 || length > 366 || period.to > today || period.from < "1001-01-01") {
    throw new BadRequestException("Choose a range of 1 to 366 days ending on or before today");
  }
  return { period, previousPeriod: { from: shift(period.from, -length), to: shift(period.from, -1) } };
}

const choices = ["outstanding", "overdue", "collected", "disputed", "due-soon", "high-risk", "efficiency", "payment-days"] as const;
export type OverviewView =
  | { kind: typeof choices[number] }
  | { kind: "aging" | "forecast"; value: number }
  | { kind: "risk" | "issued" | "received" | "customer"; value: string };

export function overviewDetailInput(query: unknown) {
  const input = object(query, ["from", "to", "view", "page"]);
  if (typeof input.view !== "string") throw new BadRequestException("Choose an overview view");
  const view = input.view;
  const kind = choices.find((choice) => choice === view);
  const match = /^(aging|forecast|risk|issued|received|customer):([^:]+)$/.exec(view);
  let filter: OverviewView;
  if (kind) filter = { kind };
  else if (match?.[1] === "aging" && /^[0-4]$/.test(match[2])) filter = { kind: "aging", value: Number(match[2]) };
  else if (match?.[1] === "forecast" && forecastDays.some((days) => String(days) === match[2])) {
    filter = { kind: "forecast", value: Number(match[2]) };
  } else if (match?.[1] === "risk" && /^(Low|Elevated|High)$/.test(match[2])) {
    filter = { kind: "risk", value: match[2] };
  } else if ((match?.[1] === "issued" || match?.[1] === "received") && /^[1-9][0-9]{3}-(0[1-9]|1[0-2])$/.test(match[2])) {
    filter = { kind: match[1], value: match[2] };
  } else if (match?.[1] === "customer") filter = { kind: "customer", value: identifier(match[2], "customer") };
  else throw new BadRequestException("Choose a valid overview view");
  if (input.page !== undefined && (typeof input.page !== "string" || !/^[1-9]\d{0,4}$/.test(input.page))) {
    throw new BadRequestException("Page must be a positive integer");
  }
  return { ...overviewRange(input), filter, page: Number(input.page ?? 1) };
}
