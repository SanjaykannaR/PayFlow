import {
  ArrowLeftRight, Bot, ChartNoAxesCombined, ChartPie, FileText, History, Inbox,
  LayoutDashboard, ListChecks, Scale, Settings, ShieldAlert, Users, UsersRound, Wallet, Workflow,
  type LucideIcon,
} from "lucide-react";
import type {Capability} from "@payflow/db/permissions";

export type WorkspaceModule = {
  slug: string;
  label: string;
  icon: LucideIcon;
  access?: Capability;
  badge?: "actionCenter" | "approvals";
  placement?: "footer";
  description?: string;
  existingPage?: { href: string; label: string };
};

export const workspaceGroups: { label: string; modules: WorkspaceModule[] }[] = [
  { label: "Workspace", modules: [
    { slug: "", label: "Overview", icon: LayoutDashboard },
    { slug: "action-center", label: "Action Center", icon: Inbox, badge: "actionCenter" },
  ] },
  { label: "Receivables", modules: [
    { slug: "customers", label: "Customers", icon: Users },
    { slug: "invoices", label: "Invoices", icon: FileText },
    { slug: "payments", label: "Payments", icon: Wallet },
    { slug: "reconciliation", label: "Reconciliation", icon: ArrowLeftRight },
  ] },
  { label: "AI & Automation", modules: [
    { slug: "ai-collection", label: "AI Collection", icon: Bot, access: "agents" },
    { slug: "risk-intelligence", label: "Risk Intelligence", icon: ShieldAlert },
    { slug: "workflows", label: "Workflows", icon: Workflow, access: "workflows" },
    { slug: "approvals", label: "Approvals", icon: ListChecks, badge: "approvals", access: "approvals" },
  ] },
  { label: "Financial Intelligence", modules: [
    { slug: "cash-flow", label: "Cash Flow", icon: ChartNoAxesCombined },
    { slug: "disputes", label: "Disputes", icon: Scale },
    { slug: "reports", label: "Reports", icon: ChartPie },
  ] },
  { label: "Administration", modules: [
    { slug: "team-management", label: "Team Management", icon: UsersRound, access: "team" },
    { slug: "audit-logs", label: "Audit Logs", icon: History, access: "audit" },
    { slug: "settings", label: "Settings", icon: Settings, access: "settings", placement: "footer",
      description: "Organization preferences and integration settings are under development." },
  ] },
];

export const workspaceModules = workspaceGroups.flatMap((group) => group.modules);

export function workspaceHref(slug: string) {
  return slug ? `/workspace/${slug}` : "/workspace";
}
