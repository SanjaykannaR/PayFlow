"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { ApprovalDetail } from "./approval-data";
import { useApprovalSubmit } from "./use-approval-submit";
import styles from "./approvals.module.css";

export { NewRequest } from "./new-request";

const labels = {
  approve: "Approve and queue", edit_approve: "Edit and approve", reject: "Reject",
  request_changes: "Request changes", reassign: "Reassign", resubmit: "Resubmit for review",
  cancel: "Cancel request", expire: "Expire request",
};

export function ApprovalControls({ endpoint, request, approvers }: {
  endpoint: string; request: ApprovalDetail; approvers: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [selected, select] = useState("");
  const { submit, pending, error, notice } = useApprovalSubmit();
  const canReview = !request.assignedTo || request.assignedTo === request.viewer;
  const selfReview = request.sensitive && request.viewer === request.createdBy;
  const reminder = typeof request.payload.subject === "string";
  const eligible = approvers.filter((person) => person.id !== request.assignedTo && (!request.sensitive || person.id !== request.createdBy));
  const options: (keyof typeof labels)[] = [];
  if (request.status === "pending" && canReview) {
    if (!selfReview) options.push("approve", ...(reminder ? ["edit_approve" as const] : []));
    options.push("reject", "request_changes");
  }
  if (["pending", "changes_requested"].includes(request.status)) {
    if (request.status === "changes_requested" && request.viewer === request.createdBy) options.push("resubmit");
    if (eligible.length) options.push("reassign");
  }
  if (["pending", "changes_requested", "approved"].includes(request.status)) options.push("cancel", "expire");

  if (!options.length && !["approved", "executing"].includes(request.status) && !notice) return null;
  const needsNote = selected === "reject" || selected === "request_changes";
  const edits = selected === "edit_approve" || selected === "resubmit" && reminder;
  return <section className={`surface ${styles.card} ${styles.stack}`}>
    <h2>Review and execution</h2>
    {request.status === "approved" && <p>Approved and queued for execution.</p>}
    {request.status === "executing" && <p>Execution is in progress. Check the delivery outcome below.</p>}
    {["approved", "executing"].includes(request.status) &&
      <button className="secondary w-fit" type="button" onClick={() => router.refresh()}>Refresh execution status</button>}
    {request.status === "pending" && selfReview && <p>A different authorized person must approve this request.</p>}
    {request.status === "pending" && !canReview && <p>The assigned approver must review this request.</p>}
    {options.length > 0 && <form className={styles.form} onSubmit={(event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const reason = String(data.get("reason") ?? "").trim();
      void submit(endpoint + "/decision", { kind: selected, version: request.version,
        ...(reason ? { reason } : {}), ...(edits ? { subject: data.get("subject"), body: data.get("body") } : {}),
        ...(selected === "reassign" ? { assignee: data.get("assignee") } : {}) });
    }}>
      <label>Decision<select value={selected} required onChange={(event) => select(event.target.value)} disabled={pending}>
        <option value="">Choose a decision</option>
        {options.map((option) => <option key={option} value={option}>{labels[option]}</option>)}
      </select></label>
      {selected === "reassign" && <label>New approver<select name="assignee" required defaultValue="">
        <option value="">Choose an approver</option>
        {eligible.map((person) => <option value={person.id} key={person.id}>{person.name}</option>)}
      </select></label>}
      {edits && <>
        <label>Subject<input name="subject" maxLength={200} required defaultValue={request.payload.subject} /></label>
        <label>Message<textarea name="body" maxLength={4000} rows={6} required defaultValue={request.payload.body} /></label>
      </>}
      {selected && <label>{needsNote ? "Reason (required)" : "Reason (optional)"}
        <textarea key={selected} name="reason" maxLength={selected === "reassign" ? 300 : 500} rows={2} required={needsNote} /></label>}
      <button className="primary w-fit" disabled={pending || !options.some((option) => option === selected)}>
        {selected && selected in labels ? labels[selected as keyof typeof labels] : "Submit decision"}
      </button>
    </form>}
    {notice && <p role="status">{notice}</p>}{error && <p role="alert">{error}</p>}
  </section>;
}
