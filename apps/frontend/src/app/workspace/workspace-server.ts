import { redirect } from "next/navigation";
import { cache } from "react";
import { authQuery, backendQuery } from "../auth-server";

type Organization = { id: string; name: string };
type Identity = {
  session: { activeOrganizationId: string | null };
  user: { name: string; email: string; emailVerified: boolean };
};

export const workspaceAccess = cache(async () => {
  const response = await authQuery("get-session");
  if (response.status === 401) redirect("/sign-in");
  if (!response.ok) throw new Error("Could not load your PayFlow session");
  const identity: Identity | null = await response.json();
  if (!identity) redirect("/sign-in");

  const organizationResponse = await authQuery("organization/list");
  if (organizationResponse.status === 401) redirect("/sign-in");
  if (!organizationResponse.ok) throw new Error("Could not load your organizations");
  const organizations: Organization[] = await organizationResponse.json();
  const activeId = organizations.find(({ id }) => id === identity.session.activeOrganizationId)?.id;
  const roleResponse = activeId ? await authQuery("organization/get-active-member-role") : null;
  if (roleResponse?.status === 401) redirect("/sign-in");
  const membership: { role: string } | null = roleResponse?.ok ? await roleResponse.json() : null;
  const canManage = membership?.role.split(",").some((role) => role === "owner" || role === "admin") ?? false;
  return { identity, organizations, activeId, canManage };
});

async function readCount(path: string) {
  try {
    const response = await backendQuery(path);
    if (!response.ok) return null;
    const { count }: { count: number } = await response.json();
    return Number.isSafeInteger(count) && count >= 0 ? count : null;
  } catch {
    return null;
  }
}

export const workspaceCounts = cache(async (orgId: string, canManage: boolean) => {
  const prefix = `/api/v1/orgs/${orgId}`;
  const [overdue, approvals] = await Promise.all([
    readCount(`${prefix}/analytics/overdue-count`),
    canManage ? readCount(`${prefix}/reminder-drafts/pending-count`) : null,
  ]);
  const actionCenter = overdue === null || (canManage && approvals === null) ? null : overdue + (approvals ?? 0);
  return { overdue, approvals, actionCenter };
});
