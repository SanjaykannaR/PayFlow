import Link from "next/link";
import { notFound } from "next/navigation";
import { workspaceModules } from "../workspace-modules";
import { workspaceAccess } from "../workspace-server";

export default async function WorkspaceModulePage({ params }: { params: Promise<{ module: string }> }) {
  const { module: slug } = await params;
  const module = workspaceModules.find((entry) => entry.slug === slug);
  if (!module?.description) notFound();

  const { activeId, canManage } = await workspaceAccess(module.access ?? "team");
  const allowed = activeId && (!module.access || canManage);

  return (
    <section aria-labelledby="module-title" className="grid max-w-4xl gap-5">
      <h1 id="module-title" className="workspace-title">{module.label}</h1>
      {!activeId ? <p className="surface p-5 text-sm text-muted">{`Select an organization to open ${module.label}.`}</p>
        : !allowed ? <p className="surface p-5 text-sm text-muted">Your organization role does not include access to this module.</p>
        : <>
          <div className="surface grid justify-items-start gap-4 p-5">
            <p className="text-sm text-muted">{module.description}</p>
            {module.existingPage && <Link className="secondary" href={module.existingPage.href}>{module.existingPage.label}</Link>}
            {slug === "cash-flow" && canManage && <Link className="secondary" href="/workspace/action-center#cash-plan">Open the seven-day cash plan</Link>}
          </div>
        </>}
    </section>
  );
}
