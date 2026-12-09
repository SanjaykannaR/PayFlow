import { BadRequestException } from "@nestjs/common";
import { cashCategories, cashFrequencies } from "@payflow/db/schema";
import { amount, calendarDate, identifier, object, requiredText } from "../receivables/input.js";

export const horizons = [7, 30, 60, 90] as const;
export type Horizon = typeof horizons[number];
export const scenarios = ["conservative", "expected", "optimistic"] as const;
export type Scenario = typeof scenarios[number];
export type Assumptions = Record<Scenario, { rateBps: number; delayDays: number }>;
export const defaultAssumptions: Assumptions = {
  conservative: { rateBps: 6500, delayDays: 14 },
  expected: { rateBps: 8500, delayDays: 7 },
  optimistic: { rateBps: 10000, delayDays: 0 },
};
export type Category = typeof cashCategories[number];
export type Frequency = typeof cashFrequencies[number];

export function horizon(raw: unknown): Horizon {
  const value = horizons.find((days) => days === raw || String(days) === raw);
  if (!value) throw new BadRequestException("Choose 7, 30, 60, or 90 days");
  return value;
}
export function whole(raw: unknown, min: number, max: number, field: string) {
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < min || raw > max) {
    throw new BadRequestException(field + " must be a whole number from " + min + " to " + max);
  }
  return raw;
}
export const version = (raw: unknown) => whole(raw, 0, 2_147_483_646, "Version");
export function assumptionsInput(raw: unknown): Assumptions {
  const values = object(raw, [...scenarios]);
  const result = Object.fromEntries(scenarios.map((scenario) => {
    const { rateBps, delayDays } = object(values[scenario], ["rateBps", "delayDays"]);
    return [scenario, { rateBps: whole(rateBps, 0, 10_000, "Collection basis points"), delayDays: whole(delayDays, 0, 90, "Delay days") }];
  })) as Assumptions;
  if (scenarios.some((key, index) => index > 0 && (result[key].rateBps < result[scenarios[index - 1]].rateBps ||
    result[key].delayDays > result[scenarios[index - 1]].delayDays))) {
    throw new BadRequestException("Increase collection rates and reduce delays from conservative to optimistic");
  }
  return result;
}

export function entryInput(raw: unknown) {
  const input = object(raw, ["name", "category", "amountPaise", "dueOn", "frequency", "endsOn"]);
  const category = cashCategories.find((value) => value === input.category);
  const frequency = cashFrequencies.find((value) => value === input.frequency);
  if (!category || !frequency || (category === "income" && frequency !== "once")) {
    throw new BadRequestException("Choose a valid category and frequency");
  }
  const dueOn = calendarDate(input.dueOn, "Due date");
  const endsOn = input.endsOn == null ? null : calendarDate(input.endsOn, "Last recurrence date");
  if (endsOn && (frequency === "once" || endsOn < dueOn)) throw new BadRequestException("End a recurring plan on or after its start");
  return { name: requiredText(input.name, "Name", 120), category, frequency, amountPaise: amount(input.amountPaise, "Amount"), dueOn, endsOn };
}

export function balanceInput(raw: unknown) {
  if (typeof raw !== "string" || !/^(0|-?[1-9][0-9]{0,14})$/.test(raw)) throw new BadRequestException("Enter a balance in whole paise");
  return raw;
}

export function settlementInput(raw: unknown) {
  const input = object(raw, ["version", "dueOn", "state", "settledOn"]);
  if (input.state !== "settled" && input.state !== "cancelled") throw new BadRequestException("Choose settle or cancel");
  if (input.state === "cancelled" && input.settledOn !== undefined) throw new BadRequestException("Only settled entries have a settlement date");
  return { version: version(input.version), dueOn: calendarDate(input.dueOn, "Occurrence date"), state: input.state,
    settledOn: input.state === "settled" ? calendarDate(input.settledOn, "Settlement date") : null } as const;
}

export type Simulation = ReturnType<typeof simulationInput>;
export function simulationInput(raw: unknown) {
  const input = object(raw, ["days", "assumptions", "invoiceDates", "expenseChanges", "extraExpenses"]);
  const list = (raw: unknown) => {
    if (raw === undefined) return [];
    if (!Array.isArray(raw) || raw.length > 30) throw new BadRequestException("Use at most 30 changes per input");
    return raw;
  };
  const invoiceDates = list(input.invoiceDates).map((raw) => {
    const { invoiceId, date } = object(raw, ["invoiceId", "date"]);
    return { invoiceId: identifier(invoiceId, "Invoice"), date: calendarDate(date, "Expected receipt date") };
  });
  const expenseChanges = list(input.expenseChanges).map((raw) => {
    const { entryId, dueOn, amountPaise } = object(raw, ["entryId", "dueOn", "amountPaise"]);
    return { entryId: identifier(entryId, "Expense"), dueOn: calendarDate(dueOn, "Expense date"),
      amountPaise: amountPaise === "0" ? 0n : amount(amountPaise, "Expense amount") };
  });
  const extraExpenses = list(input.extraExpenses).map((raw) => {
    const { title, date, amountPaise } = object(raw, ["title", "date", "amountPaise"]);
    return { title: requiredText(title, "Expense title", 120), date: calendarDate(date, "Expense date"),
      amountPaise: amount(amountPaise, "Expense amount") };
  });
  if (new Set(invoiceDates.map(({ invoiceId }) => invoiceId)).size !== invoiceDates.length ||
    new Set(expenseChanges.map(({ entryId, dueOn }) => entryId + dueOn)).size !== expenseChanges.length) {
    throw new BadRequestException("Each invoice or expense occurrence can appear once");
  }
  return { days: horizon(input.days), assumptions: input.assumptions === undefined ? undefined : assumptionsInput(input.assumptions),
    invoiceDates, expenseChanges, extraExpenses };
}
