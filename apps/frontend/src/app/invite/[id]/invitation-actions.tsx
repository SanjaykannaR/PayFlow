"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { submitAuth } from "../../auth-request";

export function InvitationActions({ id, email, verified }: { id: string; email: string; verified: boolean }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function act(action: "accept" | "verify" | "sign-out") {
    setPending(true);
    setNotice("");
    setError("");
    try {
      if (action === "accept") {
        await submitAuth("organization/accept-invitation", { invitationId: id });
        window.location.replace("/workspace");
      } else if (action === "sign-out") {
        await submitAuth("sign-out", {});
        window.location.replace(`/sign-in?invitation=${encodeURIComponent(id)}`);
      } else {
        await submitAuth("send-verification-email", { email });
        setNotice("Open the verification link in your inbox, then return here and select Check verification.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The request failed. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      {verified ? <button className="primary" disabled={pending} onClick={() => void act("accept")}>
        Accept invitation
      </button> : <>
        <p>Verify the invited email address before accepting.</p>
        <button className="primary" disabled={pending} onClick={() => void act("verify")}>Send verification email</button>
        <button className="text-blue-800 underline" onClick={() => router.refresh()}>Check verification</button>
      </>}
      <button className="text-blue-800 underline" disabled={pending} onClick={() => void act("sign-out")}>
        Sign in with a different account
      </button>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert" className="text-red-700">{error}</p>}
    </>
  );
}
