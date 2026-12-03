import type { ReactNode } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { authQuery } from "../auth-server";
import { Brand } from "../brand";
import { WorkspaceControls, type Organization } from "./workspace-controls";
import { WorkspaceNav } from "./workspace-nav";
import styles from "./shell.module.css";

export default async function WorkspaceLayout({ children }: { children: ReactNode }) {
  const response = await authQuery("get-session");
  if (response.status === 401) redirect("/sign-in");
  if (!response.ok) throw new Error("Could not load your PayFlow session");
  const identity = await response.json();
  if (!identity) redirect("/sign-in");

  const organizationResponse = await authQuery("organization/list");
  if (organizationResponse.status === 401) redirect("/sign-in");
  if (!organizationResponse.ok) throw new Error("Could not load your organizations");
  const organizations: Organization[] = await organizationResponse.json();
  const activeId = identity.session.activeOrganizationId ?? "";
  let canInvite = false;
  if (organizations.some(({ id }) => id === activeId)) {
    const roleResponse = await authQuery("organization/get-active-member-role");
    if (roleResponse.ok) {
      const { role }: { role: string } = await roleResponse.json();
      canInvite = role.split(",").some((value) => value === "owner" || value === "admin");
    }
  }

  return (
    <div className={styles.shell}>
      <a className={styles.skip} href="#workspace-content">
        Skip to Workspace Content
      </a>
      <aside className={styles.rail}>
        <Link href="/workspace" className={styles.brand}><Brand /></Link>
        <WorkspaceNav />
      </aside>
      <div className={styles.content}>
        <header className={styles.topbar}>
          <WorkspaceControls organizations={organizations} activeId={activeId}
            name={identity.user.name} email={identity.user.email} emailVerified={identity.user.emailVerified} canInvite={canInvite} />
        </header>
        <main id="workspace-content" tabIndex={-1} className={styles.main}>{children}</main>
      </div>
    </div>
  );
}
