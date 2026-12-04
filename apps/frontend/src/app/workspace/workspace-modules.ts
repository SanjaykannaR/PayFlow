import {
  ArrowLeftRight, Bot, ChartNoAxesCombined, ChartPie, FileText, History, Inbox,
  LayoutDashboard, ListChecks, Scale, Settings, ShieldAlert, Users, UsersRound, Wallet, Workflow,
  type LucideIcon,
} from "lucide-react";

export type WorkspaceModule = {
  slug: string;
  label: string;
  icon: LucideIcon;
  access?: "manager";
  badge?: "actionCenter" | "approvals";
  placement?: "footer";
  description?: string;
  existingPage?: { href: string; label: string };
};

export const workspaceGroups: { label: string; modules: WorkspaceModule[] }[] = [
  { label: "Workspace", modules: [
    { slug: "", label: "Overview", icon: LayoutDashboard },
    { slug: "action-center", label: "Action Center", icon: Inbox, badge: "actionCenter",
      description: "A shared task queue, priorities, and recommendations are under development." },
  ] },
  { label: "Receivables", modules: [
    { slug: "customers", label: "Customers", icon: Users },
    { slug: "invoices", label: "Invoices", icon: FileText },
    { slug: "payments", label: "Payments", icon: Wallet,
      description: "Organization-wide payment history and payment method tracking are under development.",
      existingPage: { href: "/workspace/invoices", label: "Record and view payments on invoices" } },
    { slug: "reconciliation", label: "Reconciliation", icon: ArrowLeftRight,
      description: "Bank statement import, duplicate detection, and invoice matching are under development." },
  ] },
  { label: "AI & Automation", modules: [
    { slug: "ai-collection", label: "AI Collection", icon: Bot, access: "manager",
      description: "The collection queue, follow-up schedule, and customer communication timeline are under development.",
      existingPage: { href: "/workspace/invoices", label: "Draft reminders and review AI runs on invoices" } },
    { slug: "risk-intelligence", label: "Risk Intelligence", icon: ShieldAlert,
      description: "Customer risk history and risk distribution reporting are under development.",
      existingPage: { href: "/workspace#invoice-attention", label: "View invoice risk scores and reasons" } },
    { slug: "workflows", label: "Workflows", icon: Workflow, access: "manager",
      description: "Workflow configuration, scheduling, and execution history are under development." },
    { slug: "approvals", label: "Approvals", icon: ListChecks, badge: "approvals", access: "manager",
      description: "A centralized approval queue and rejection history are under development.",
      existingPage: { href: "/workspace/invoices", label: "Review and approve reminders on invoices" } },
  ] },
  { label: "Financial Intelligence", modules: [
    { slug: "cash-flow", label: "Cash Flow", icon: ChartNoAxesCombined,
      description: "Cash balances, expenses, and scenario forecasts are under development.",
      existingPage: { href: "/workspace#expected-inflows", label: "View the 7, 30, and 60-day inflow forecast" } },
    { slug: "disputes", label: "Disputes", icon: Scale,
      description: "An organization-wide case register, evidence uploads, and AI summaries are under development.",
      existingPage: { href: "/workspace/invoices", label: "Manage disputes on invoices" } },
    { slug: "reports", label: "Reports", icon: ChartPie,
      description: "Report filters, collection performance reports, and exports are under development.",
      existingPage: { href: "/workspace#receivables-aging", label: "View the receivables aging breakdown" } },
  ] },
  { label: "Administration", modules: [
    { slug: "team-management", label: "Team Management", icon: UsersRound, access: "manager",
      description: "Member status and role management screens are under development. You can invite members from your profile menu." },
    { slug: "audit-logs", label: "Audit Logs", icon: History, access: "manager",
      description: "Organization-wide audit filters and search are under development.",
      existingPage: { href: "/workspace/invoices", label: "View collection activity on invoices" } },
    { slug: "settings", label: "Settings", icon: Settings, access: "manager", placement: "footer",
      description: "Organization preferences and integration settings are under development." },
  ] },
];

export const workspaceModules = workspaceGroups.flatMap((group) => group.modules);

export function workspaceHref(slug: string) {
  return slug ? `/workspace/${slug}` : "/workspace";
}
