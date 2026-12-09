import Link from "next/link";
import { redirect } from "next/navigation";
import { authQuery, backendQuery } from "../../auth-server";
import { CustomerManager, type Customer } from "./customer-manager";

export default async function CustomersPage({ searchParams }: {
  searchParams: Promise<{ after?: string }>;
}) {
  const session = await authQuery("get-session");
  if (session.status === 401) redirect("/sign-in");
  if (!session.ok) throw new Error("Unable to load your session");
  const identity = await session.json();
  if (!identity) redirect("/sign-in");
  const orgId: string | null = identity.session.activeOrganizationId;
  const { after } = await searchParams;
  const response = orgId
    ? await backendQuery(`/api/v1/orgs/${orgId}/customers${after ? `?after=${encodeURIComponent(after)}` : ""}`)
    : null;
  if (response?.status === 401) redirect("/sign-in");
  if (response?.status === 400 && after) redirect("/workspace/customers");
  if (response && !response.ok && response.status !== 403) throw new Error("Unable to load customers");

  return (
    <section className="grid gap-6">
      {orgId && response?.ok
        ? <CustomerResults orgId={orgId} data={await response.json()} after={after} />
        : <div><h1 className="workspace-title">Customers</h1><p className="workspace-subtitle">Select an organization to manage its customers.</p></div>}
    </section>
  );
}

async function CustomerResults({ orgId, data, after }: {
  orgId: string;
  data: { items: Customer[]; nextCursor: string | null };
  after?: string;
}) {
  const response = await authQuery("organization/get-active-member-role");
  const role: string = response.ok ? (await response.json()).role : "";
  const editable = role.split(",").some((value) => value === "owner" || value === "admin");

  return <>
    <CustomerManager key={orgId} orgId={orgId} items={data.items} editable={editable} />
    {(after || data.nextCursor) && <nav aria-label="Customer pages" className="flex gap-4 text-sm font-medium text-brand-hover">
      {after && <Link href="/workspace/customers">First page</Link>}
      {data.nextCursor && <Link href={`?after=${encodeURIComponent(data.nextCursor)}`}>Next page</Link>}
    </nav>}
  </>;
}
