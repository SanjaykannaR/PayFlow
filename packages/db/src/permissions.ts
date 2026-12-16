export const roles = ["owner","admin","finance_manager","accountant","collection_executive","viewer"] as const;
export type Role = typeof roles[number];
export const roleLabels: Record<Role,string> = {
  owner:"Organization Owner", admin:"Administrator", finance_manager:"Finance Manager",
  accountant:"Accountant", collection_executive:"Collection Executive", viewer:"Read-only Viewer",
};
export const capabilities = ["customers","invoices","payments","reversals","reconciliation","agents","approvals","workflows","reports","settings","team","audit"] as const;
export type Capability = typeof capabilities[number];
export const capabilityLabels: Record<Capability,string> = {
  customers:"Customer management", invoices:"Invoice management", payments:"Payment recording",
  reversals:"Payment reversals", reconciliation:"Reconciliation", agents:"AI agent execution",
  approvals:"Approval actions", workflows:"Workflow management", reports:"Saved financial reports",
  settings:"Organization settings", team:"Team administration", audit:"Audit log access",
};
const finance: Capability[] = ["customers","invoices","payments","reversals","reconciliation","agents","approvals","workflows","reports","audit"];
export const permissions: Record<Role, readonly Capability[]> = {
  owner: capabilities, admin: capabilities, finance_manager: finance,
  accountant: ["customers","invoices","payments","reconciliation","reports"],
  collection_executive: ["agents","reports"], viewer: [],
};
export function allows(role: string, capability: Capability) {
  // Legacy member memberships preserve read-only access.
  return role.split(",").some(r => permissions[r as Role]?.includes(capability));
}
