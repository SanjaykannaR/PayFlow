"use client";

import type { FormEvent } from "react";
import { useApprovalSubmit } from "./use-approval-submit";

export function NewRequest({ endpoint, resourceId, type }: {
  endpoint: string; resourceId: string; type: "reminder" | "formal_communication" | "dispute_escalation" | "workflow";
}) {
  const { submit, pending, error } = useApprovalSubmit();
  const note = type === "dispute_escalation" || type === "workflow";
  const label = type === "dispute_escalation" ? "Request dispute escalation" : type === "workflow" ? "Request a collections pause" : "Review existing draft";

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void submit(endpoint, { type, resourceId, ...(note ? { reason: String(form.get("reason")) } : {}) }, true);
  }

  const form = <form className="grid min-w-0 gap-4" onSubmit={create}>
    {note && <label className="grid gap-1.5 font-medium">Reason
      <textarea className="max-w-full" name="reason" required maxLength={500} rows={2} />
    </label>}
    <button className="secondary w-fit" disabled={pending}>{note ? "Submit for approval" : label}</button>
    {error && <p role="alert">{error}</p>}
  </form>;
  return note ? <details className="min-w-0 space-y-4"><summary className="cursor-pointer font-semibold">{label}</summary>{form}</details> : form;
}
