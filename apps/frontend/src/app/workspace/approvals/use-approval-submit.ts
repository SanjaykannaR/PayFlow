"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { approvalPath } from "./approval-data";

export function useApprovalSubmit() {
  const router = useRouter();
  const retry = useRef<{ body: string; key: string } | null>(null);
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function submit(path: string, values: object, open = false) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    setNotice("");
    const body = JSON.stringify(values);
    if (retry.current?.body !== body) retry.current = { body, key: crypto.randomUUID() };
    try {
      const response = await fetch(path, { method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": retry.current.key }, body });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.message ?? "The approval could not be updated.");
      retry.current = null;
      if (open) router.push(approvalPath + "/" + result.approvalRequestId);
      else setNotice(result.status === "approved" ? "Approved and queued for execution." : "Approval request updated.");
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The approval could not be updated.");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  return { submit, pending, error, notice };
}
