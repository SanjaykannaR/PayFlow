"use client";

import { Building2, ChevronDown } from "lucide-react";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { submitAuth } from "../auth-request";
import styles from "./shell.module.css";

export type Organization = { id: string; name: string };

export function WorkspaceControls({ organizations, activeId, name, email, emailVerified, canInvite,
  allowOrganizationCreation, identityEmailEnabled, googleEnabled }: {
  organizations: Organization[];
  activeId: string;
  name: string;
  email: string;
  emailVerified: boolean;
  canInvite: boolean;
  allowOrganizationCreation: boolean;
  identityEmailEnabled: boolean;
  googleEnabled: boolean;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState("");
  const selected = organizations.find(({ id }) => id === activeId);
  const displayName = name.trim() || email;
  const initials = displayName.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase();

  async function change(path: string, body: object) {
    setPending(true);
    setError("");
    setNotice("");
    try {
      await submitAuth(path, body);
      if (path === "sign-out") {
        window.location.replace("/sign-in");
      } else if (path === "send-verification-email") {
        setNotice("Check your inbox for the verification link.");
      } else if (path === "organization/invite-member") {
        setNotice("Invitation email sent.");
      } else {
        window.location.replace(window.location.pathname === "/workspace"
          ? `/workspace${window.location.search}` : window.location.pathname);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The request failed. Try again.");
    } finally {
      setPending(false);
    }
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void change("organization/create", Object.fromEntries(new FormData(event.currentTarget)));
  }

  return (
    <div className={styles.controls}>
        <div className={styles.organization}>
          <Building2 size={17} aria-hidden="true" />
          <label className="sr-only" htmlFor="workspace-organization">Organization</label>
          <select id="workspace-organization" name="organization" value={selected?.id ?? ""} disabled={pending || organizations.length === 0}
            onChange={(event) => void change("organization/set-active", { organizationId: event.target.value || null })}>
            <option value="">{organizations.length ? "Choose an organization" : "No organizations yet"}</option>
            {organizations.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
          <ChevronDown size={14} aria-hidden="true" />
        </div>
      <details className={styles.settings} onKeyDown={(event) => {
        if (event.key === "Escape" && event.currentTarget.open) {
          event.currentTarget.open = false;
          event.currentTarget.querySelector("summary")?.focus();
        }
      }}>
        <summary aria-label="Workspace Settings">
          <span className={styles.avatar} aria-hidden="true">{initials}</span>
          <span className={styles.settingsText}>{displayName}</span>
          <ChevronDown className={styles.chevron} size={14} aria-hidden="true" />
        </summary>
        <div className={styles.settingsPanel} aria-busy={pending}>
          <div className="border-b border-slate-200 pb-3">
            <p className="text-xs font-semibold text-slate-600">Signed in as</p>
            <p className="text-sm font-semibold" translate="no">{email}</p>
          </div>
          {googleEnabled && <Link href="/account/sign-in-methods" prefetch={false} className={styles.settingLink}>Sign-in methods</Link>}
          {allowOrganizationCreation && <button type="button" className={styles.settingLink} disabled={pending} onClick={() => setCreating(!creating)}>
            {creating ? "Cancel" : "Create Organization"}
          </button>}
          {allowOrganizationCreation && creating && <form autoComplete="off" className="grid gap-3" onSubmit={create}>
            <label>Organization name<input name="name" maxLength={160} required /></label>
            <label>Organization slug<input name="slug" maxLength={120} pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
              spellCheck={false} aria-describedby="slug-help" required /></label>
            <p className="text-sm text-slate-600" id="slug-help">Use lowercase letters, numbers, and hyphens between words.</p>
            <button className="primary" disabled={pending}>{pending ? "Creating…" : "Create Organization"}</button>
          </form>}
          {identityEmailEnabled && !emailVerified && <button className={styles.settingLink} disabled={pending}
            onClick={() => void change("send-verification-email", { email })}>Send Verification Email</button>}
          {identityEmailEnabled && selected && canInvite && <form className="grid gap-2 border-t border-slate-200 pt-3"
            onSubmit={(event) => {
              event.preventDefault();
              const fields = new FormData(event.currentTarget);
              void change("organization/invite-member", {
                email: fields.get("email"), role: "member", organizationId: selected.id, resend: true,
              });
            }}>
            <label className="text-sm">Invite a member
              <input name="email" type="email" autoComplete="off" spellCheck={false} required />
            </label>
            <button className="primary justify-self-start" disabled={pending}>{pending ? "Sending…" : "Send Invitation"}</button>
          </form>}
          <button type="button" className={styles.settingLink} disabled={pending}
            onClick={() => void change("sign-out", {})}>Sign Out</button>
          {notice && <p role="status" className="text-sm">{notice}</p>}
        </div>
      </details>
      {error && <p role="alert" className={styles.controlError}>{error}</p>}
    </div>
  );
}
