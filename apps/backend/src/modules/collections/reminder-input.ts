import { BadRequestException } from "@nestjs/common";
import { requiredText } from "../receivables/input.js";

export function reminderContent(input: Record<string, unknown>) {
  const subject = requiredText(input.subject, "subject", 200);
  if (/[\r\n\u2028\u2029]/.test(subject)) throw new BadRequestException("Subject must be one line");
  return { subject, body: requiredText(input.body, "body", 4000) };
}

export function reminderRevision(value: unknown) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 2_147_483_647) {
    throw new BadRequestException("Revision must be a positive integer");
  }
  return value;
}
