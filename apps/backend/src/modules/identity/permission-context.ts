import { AsyncLocalStorage } from "node:async_hooks";
import type { Capability } from "@payflow/db/permissions";
export const permissionContext = new AsyncLocalStorage<{ org: string; capability: Capability }>();
export function routeCapability(path: string): Capability {
  path = path.toLowerCase();
  if (path.includes("/reports/activity")) return "agents";
  if (path.includes("/reports/workflows")) return "workflows";
  if (path.includes("/team")) return "team";
  if (path.includes("/risk/thresholds") || path.includes("/cash-flow/balance")) return "settings";
  if (path.includes("/cash-flow") || path.includes("/disputes")) return "invoices";
  if (path.includes("/action-center")) return "agents";
  if (path.includes("/reverse")) return "reversals";
  if (path.includes("/approval") || path.includes("/approve") || path.includes("/send")) return "approvals";
  if (path.includes("/collection") || path.includes("/reminder") || path.includes("/insights") || path.includes("/explanation")) return "agents";
  if (path.includes("/workflow")) return "workflows";
  if (path.includes("/reconciliation")) return "reconciliation";
  if (path.includes("/payment")) return "payments";
  if (path.includes("/invoice")) return "invoices";
  if (path.includes("/customer")) return "customers";
  if (path.includes("/audit")) return "audit";
  if (path.includes("/setting")) return "settings";
  return "reports";
}
