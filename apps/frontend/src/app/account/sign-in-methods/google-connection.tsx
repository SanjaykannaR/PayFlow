"use client";

import { useState } from "react";
import { continueWithGoogle } from "../../auth-request";

export function GoogleConnection({ failed }: { failed: boolean }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(failed ? "Google could not be connected. Use a Google account with your PayFlow email." : "");
  async function connect() {
    setPending(true);
    setError("");
    try {
      await continueWithGoogle("link-social", "/account/sign-in-methods", "/account/sign-in-methods");
    } catch {
      setError("Could not start the connection. Sign in again with your password and retry.");
      setPending(false);
    }
  }
  return <section className="surface grid gap-3 p-4">
    <p>Use a Google account with the same email address as your PayFlow account.</p>
    {error && <p role="alert">{error}</p>}
    <button type="button" className="secondary w-fit" disabled={pending} onClick={() => void connect()}>
      {pending ? "Connecting to Google…" : "Connect Google"}
    </button>
  </section>;
}
