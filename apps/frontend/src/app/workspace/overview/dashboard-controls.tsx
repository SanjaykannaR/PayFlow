"use client";

import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";

export function DashboardRefresh() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return <button type="button" className="secondary" disabled={pending} onClick={() => startTransition(() => router.refresh())}>
    <RefreshCw size={16} aria-hidden="true" />{pending ? "Refreshing…" : "Refresh"}
  </button>;
}
