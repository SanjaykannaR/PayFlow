import { auditEvents } from "@payflow/db/schema";
import type { Transaction } from "../identity/tenant-access.js";
import { auditContext } from "../identity/request-context.js";

const secretKey = /password|secret|token|authorization|credential|api.?key|bank.?account|routing|cookie|session/i;
const privateValue = /^(?:password|bearer\s|sk-[a-z0-9]|gh[pousr]_[a-z0-9])/i;

export function sanitizeAuditValue(value: unknown, depth=0): unknown {
  if (depth > 4) return "[omitted]";
  if (Array.isArray(value)) return value.slice(0,50).map(item=>sanitizeAuditValue(item,depth+1));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string,unknown>).slice(0,50)
      .map(([key,item])=>[key,secretKey.test(key)?"[redacted]":sanitizeAuditValue(item,depth+1)]));
  }
  if (typeof value === "string") return privateValue.test(value) ? "[redacted]" : value.slice(0,2000);
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  return String(value).slice(0,200);
}

function category(action: string) {
  if (action.startsWith("team.")) return "team";
  if (action.startsWith("customer.")) return "customer";
  if (action.startsWith("invoice.")) return "invoice";
  if (action.startsWith("payment.")) return "payment";
  if (action.startsWith("reconciliation.")) return "reconciliation";
  if (action.startsWith("risk.")) return "risk";
  if (action.startsWith("approval.")) return "approval";
  if (action.startsWith("workflow.")) return "workflow";
  if (action.startsWith("dispute.")) return "dispute";
  if (action.startsWith("organization.") || action.startsWith("cash.")) return "settings";
  if (action.startsWith("auth.") || action.startsWith("security.")) return "authentication";
  if (action.startsWith("ai.") || action.startsWith("collections.") || action.startsWith("analytics.insights.")) return "ai_agent";
  return "financial";
}

export async function recordEvent(transaction: Transaction, event: typeof auditEvents.$inferInsert) {
  const context=auditContext.getStore();
  const metadata=(sanitizeAuditValue(event.metadata??{}) as Record<string,unknown>);
  const before=metadata.previous??metadata.previousRole;
  const after=metadata.updated??(metadata.role!==undefined||metadata.suspended!==undefined?metadata:null);
  const status=event.status??(/failed|failure|rejected|denied/i.test(event.action)?"failed":"succeeded");
  await transaction.insert(auditEvents).values({
    ...event,
    actorType:event.actorType??(event.action.startsWith("ai.")||event.action.startsWith("collections.")||event.action.startsWith("analytics.insights.")?"ai_agent":"user"),
    category:event.category??category(event.action),
    resourceType:event.resourceType??event.action.split(".")[0],
    status,
    correlationId:event.correlationId??context?.correlationId,
    previousValue:event.previousValue??(before===undefined||before===null?null:{value:before}),
    updatedValue:event.updatedValue??(after===undefined||after===null?null:{value:after}),
    requestMetadata:event.requestMetadata??context?.metadata??{},
    metadata:metadata as Record<string,string>,
  });
}
