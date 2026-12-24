"use client";

import { Menu, PanelLeftClose, PanelLeftOpen, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Brand } from "../brand";
import { allows } from "@payflow/db/permissions";
import { workspaceGroups, workspaceHref, workspaceModules, type WorkspaceModule } from "./workspace-modules";
import styles from "./shell.module.css";

type Counts = { actionCenter: number | null; approvals: number | null } | null;

function WorkspaceLink({ module, pathname, counts, onNavigate }: {
  module: WorkspaceModule;
  pathname: string;
  counts: Counts;
  onNavigate?: () => void;
}) {
  const { slug, label, icon: Icon, badge } = module;
  const href = workspaceHref(slug);
  const active = href === pathname || pathname.startsWith(slug ? `${href}/` : "/workspace/overview/");
  const count = badge ? counts?.[badge] : null;
  const badgeLabel = badge === "approvals"
    ? `pending approval${count === 1 ? "" : "s"}`
    : `item${count === 1 ? "" : "s"} to review`;

  return (
    <Link href={href} prefetch={false} aria-current={active ? "page" : undefined} onNavigate={onNavigate}
      onKeyDown={(event) => {
        if (event.key === "Escape") event.currentTarget.dataset.hideTooltip = "true";
      }}
      onBlur={(event) => delete event.currentTarget.dataset.hideTooltip}
      onMouseLeave={(event) => delete event.currentTarget.dataset.hideTooltip}>
      <Icon aria-hidden="true" size={18} />
      <span className={styles.navLabel}>{label}</span>
      {!!count && <>
        <span className={styles.navBadge} aria-hidden="true">{count > 99 ? "99+" : count}</span>
        <span className="sr-only">{`${count} ${badgeLabel}`}</span>
      </>}
      <span className={styles.navTooltip} aria-hidden="true">{label}</span>
    </Link>
  );
}

function WorkspaceNav({ counts, role, onNavigate }: { counts: Counts; role:string; onNavigate?: () => void }) {
  const pathname = usePathname();
  const canSee = (module: WorkspaceModule) => !module.access || allows(role, module.access);
  const groups = workspaceGroups.map((group) => ({
    label: group.label,
    modules: group.modules.filter((module) => module.placement !== "footer" && canSee(module)),
  })).filter((group) => group.modules.length > 0);
  const footer = workspaceModules.filter((module) => module.placement === "footer" && canSee(module));
  return (
    <nav className={styles.navigation} aria-label="Workspace">
      <div className={styles.navGroups}>
        {groups.map((group) => (
          <div className={styles.navGroup} key={group.label}>
            <h2 className={styles.navHeading}>{group.label}</h2>
            <ul className={styles.navList}>
              {group.modules.map((module) => (
                <li key={module.slug}>
                  <WorkspaceLink module={module} pathname={pathname} counts={counts} onNavigate={onNavigate} />
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      {footer.length > 0 && <div className={styles.navFooter}>
        {footer.map((module) => (
          <WorkspaceLink key={module.slug} module={module} pathname={pathname} counts={counts} onNavigate={onNavigate} />
        ))}
      </div>}
    </nav>
  );
}

export function WorkspaceShell({ counts, orgId, canManage, role, controls, children }: {
  counts: Counts;
  orgId?: string;
  canManage: boolean;
  role:string;
  controls: ReactNode;
  children: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [polled, setPolled] = useState<{ source: Counts; orgId: string; counts: Counts }>();
  const drawer = useRef<HTMLDialogElement>(null);
  const pathname = usePathname();
  const visibleCounts = polled?.source === counts && polled.orgId === orgId ? polled.counts : counts;

  useEffect(() => {
    if (!orgId) return;
    const prefix = "/api/v1/orgs/" + orgId;
    const abort = new AbortController();
    let pending = false;
    async function readCount(path: string) {
      try {
        const response = await fetch(prefix + path, { cache: "no-store", signal: abort.signal });
        if (!response.ok) return null;
        const { count } = await response.json();
        return Number.isSafeInteger(count) && count >= 0 ? count as number : null;
      } catch { return null; }
    }
    async function refreshBadge() {
      if (pending || !orgId || document.visibilityState !== "visible") return;
      pending = true;
      try {
        const [actionCenter, approvals] = await Promise.all([
          readCount("/action-center/open-count"), canManage ? readCount("/approval-requests/pending-count") : null,
        ]);
        if (!abort.signal.aborted) {
          setPolled({ source: counts, orgId, counts: { actionCenter, approvals } });
        }
      } finally {
        pending = false;
      }
    }
    const timer = window.setInterval(refreshBadge, 30_000);
    document.addEventListener("visibilitychange", refreshBadge);
    return () => {
      abort.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshBadge);
    };
  }, [orgId, canManage, counts]);

  useEffect(() => {
    drawer.current?.close();
  }, [pathname]);

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 961px)");
    function closeOnDesktop() {
      if (desktop.matches) drawer.current?.close();
    }
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, []);

  return (
    <div className={styles.shell} data-collapsed={collapsed}>
      <a className={styles.skip} href="#workspace-content">Skip to Workspace Content</a>
      <aside className={styles.rail} aria-label="Workspace sidebar">
        <div className={styles.railHeader}>
          <Link href="/workspace" className={styles.brand} aria-label="PayFlow AI overview"><Brand /></Link>
          <button type="button" className={styles.iconButton} onClick={() => setCollapsed(!collapsed)}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} aria-expanded={!collapsed} aria-controls="workspace-sidebar-links">
            {collapsed ? <PanelLeftOpen aria-hidden="true" size={18} /> : <PanelLeftClose aria-hidden="true" size={18} />}
          </button>
        </div>
        <div id="workspace-sidebar-links" className={styles.railLinks}><WorkspaceNav counts={visibleCounts} role={role} /></div>
      </aside>
      <dialog ref={drawer} id="workspace-navigation-drawer" className={styles.drawer} aria-label="Workspace navigation"
        onClose={() => setDrawerOpen(false)} onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}>
        <div className={styles.drawerPanel}>
          <div className={styles.railHeader}>
            <Link href="/workspace" className={styles.brand} aria-label="PayFlow AI overview"
              onNavigate={() => drawer.current?.close()}><Brand /></Link>
            <button type="button" autoFocus className={styles.iconButton} aria-label="Close navigation"
              onClick={() => drawer.current?.close()}><X aria-hidden="true" size={20} /></button>
          </div>
          <div className={styles.railLinks}><WorkspaceNav counts={visibleCounts} role={role} onNavigate={() => drawer.current?.close()} /></div>
        </div>
      </dialog>
      <div className={styles.content}>
        <header className={styles.topbar}>
          <div className={styles.mobileBar}>
            <button type="button" className={styles.iconButton} aria-label="Open navigation"
              aria-expanded={drawerOpen} aria-haspopup="dialog" aria-controls="workspace-navigation-drawer"
              onClick={() => {
                drawer.current?.showModal();
                drawer.current?.querySelector("button")?.focus();
                setDrawerOpen(true);
              }}><Menu size={21} aria-hidden="true" /></button>
            <Link href="/workspace" className={styles.brand} aria-label="PayFlow AI overview"><Brand /></Link>
          </div>
          {controls}
        </header>
        <main id="workspace-content" tabIndex={-1} className={styles.main}>{children}</main>
      </div>
    </div>
  );
}
