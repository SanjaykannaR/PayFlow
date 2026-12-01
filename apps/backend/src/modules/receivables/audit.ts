import { auditEvents } from "@payflow/db/schema";
import type { Transaction } from "../identity/tenant-access.js";

export async function recordEvent(transaction: Transaction, event: typeof auditEvents.$inferInsert) {
  await transaction.insert(auditEvents).values(event);
}
