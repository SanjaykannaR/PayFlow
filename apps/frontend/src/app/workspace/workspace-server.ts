import { redirect } from "next/navigation";
import { cache } from "react";
import { authQuery, backendQuery } from "../auth-server";
import { allows, type Capability } from "@payflow/db/permissions";

type Organization = { id: string; name: string };
type Identity = {
  session: { activeOrganizationId: string | null };
  user: { name: string; email: string; emailVerified: boolean };
};

const workspaceIdentity = cache(async () => {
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
  const validation = activeId ? await backendQuery(`/api/v1/orgs/${activeId}/team/me`) : null;
  return { identity, organizations, activeId, role: validation?.ok ? membership?.role ?? "" : "" };
});

export const workspaceAccess = cache(async (capability: Capability = "team") => {
  const context = await workspaceIdentity();
  return { ...context, canManage: allows(context.role, capability) };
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
  const [actionCenter, approvals] = await Promise.all([
    readCount(`${prefix}/action-center/open-count`),
    canManage ? readCount(`${prefix}/approval-requests/pending-count`) : null,
  ]);
  return { approvals, actionCenter };
});
