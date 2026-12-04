import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { workspaceModules } from "../workspace-modules";
import { workspaceAccess, workspaceCounts } from "../workspace-server";

const countFormat = new Intl.NumberFormat("en-IN");

function countText(count: number | null) {
  return count === null ? "Unavailable" : countFormat.format(count);
}

export default async function WorkspaceModulePage({ params }: { params: Promise<{ module: string }> }) {
  const { module: slug } = await params;
  const module = workspaceModules.find((entry) => entry.slug === slug);
  if (!module?.description) notFound();

  const { activeId, canManage } = await workspaceAccess();
  const allowed = activeId && (module.access !== "manager" || canManage);

  return (
    <section aria-labelledby="module-title" className="grid max-w-4xl gap-5">
      <h1 id="module-title" className="workspace-title">{module.label}</h1>
      {!activeId ? <p className="surface p-5 text-sm text-muted">{`Select an organization to open ${module.label}.`}</p>
        : !allowed ? <p className="surface p-5 text-sm text-muted">This module is available to organization owners and admins.</p>
        : <>
          {module.badge && <Suspense fallback={<p role="status" className="text-sm text-muted">Loading counts…</p>}>
            <ModuleCounts orgId={activeId} canManage={canManage} showOverdue={module.badge === "actionCenter"} />
          </Suspense>}
          <div className="surface grid justify-items-start gap-4 p-5">
            <p className="text-sm text-muted">{module.description}</p>
            {module.existingPage && <Link className="secondary" href={module.existingPage.href}>{module.existingPage.label}</Link>}
            {module.badge === "actionCenter" && <Link className="secondary" href="/workspace/invoices">Open invoices</Link>}
          </div>
        </>}
    </section>
  );
}

async function ModuleCounts({ orgId, canManage, showOverdue }: {
  orgId: string;
  canManage: boolean;
  showOverdue: boolean;
}) {
  const counts = await workspaceCounts(orgId, canManage);
  return (
    <dl className="surface grid gap-4 p-5 text-sm">
      {showOverdue && <div>
        <dt className="text-muted">Overdue invoices</dt>
        <dd className="mt-1 font-semibold">{countText(counts.overdue)}</dd>
      </div>}
      {canManage && <div>
        <dt className="text-muted">Pending reminder approvals</dt>
        <dd className="mt-1 font-semibold">{countText(counts.approvals)}</dd>
      </div>}
    </dl>
  );
}
