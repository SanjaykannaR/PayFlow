import type { ReactNode } from "react";
import { googleSignInAvailable } from "../auth-server";
import { WorkspaceControls } from "./workspace-controls";
import { WorkspaceShell } from "./workspace-nav";
import { workspaceAccess, workspaceCounts } from "./workspace-server";

export default async function WorkspaceLayout({ children }: { children: ReactNode }) {
  const [{ identity, organizations, activeId, canManage, role }, googleEnabled] = await Promise.all([
    workspaceAccess(), googleSignInAvailable(),
  ]);
  const counts = activeId ? await workspaceCounts(activeId, canManage) : null;
  return (
    <WorkspaceShell counts={counts} orgId={activeId} canManage={canManage} role={role} controls={
      <WorkspaceControls organizations={organizations} activeId={activeId ?? ""}
        name={identity.user.name} email={identity.user.email} emailVerified={identity.user.emailVerified} canInvite={canManage}
        googleEnabled={googleEnabled}
        allowOrganizationCreation={process.env.PAYFLOW_DISABLE_SIGNUP !== "1"}
        identityEmailEnabled={process.env.PAYFLOW_DISABLE_IDENTITY_EMAIL !== "1"} />
    }>
      {children}
    </WorkspaceShell>
  );
}
