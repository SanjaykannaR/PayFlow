"use client";

import { ArrowRight, LoaderCircle } from "lucide-react";
import { useState, type FormEvent } from "react";
import { submitAuth } from "../auth-request";
import { Brand } from "../brand";
import styles from "./sign-in.module.css";

export default function SignIn() {
  const [register, setRegister] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError("");
    const fields = new FormData(event.currentTarget);
    try {
      await submitAuth(register ? "sign-up/email" : "sign-in/email", Object.fromEntries(fields));
      const invitation = new URLSearchParams(window.location.search).get("invitation");
      window.location.assign(invitation ? `/invite/${encodeURIComponent(invitation)}` : "/workspace");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The request failed. Try again.");
      setPending(false);
    }
  }

  return (
    <main className={styles.screen}>
      <section className={styles.story} aria-label="About PayFlow AI">
        <Brand />
        <p>Track Invoices and Cash Flow</p>
        <div className={styles.art} aria-hidden="true">
          <span /><span /><span /><span /><span /><span />
        </div>
      </section>
      <section className={styles.auth} aria-labelledby="sign-in-heading">
        <div className={styles.mobileBrand}><Brand /></div>
        <h1 id="sign-in-heading">{register ? "Create Your PayFlow Account" : "Sign In to PayFlow AI"}</h1>
        <form onSubmit={submit} className={styles.form} aria-busy={pending}>
          {register && <label>Name<input name="name" autoComplete="name" required /></label>}
          <label>Email<input name="email" type="email" autoComplete="email" spellCheck={false} required /></label>
          <label>Password<input name="password" type="password" minLength={register ? 12 : undefined}
            aria-describedby={register ? "password-help" : undefined}
            autoComplete={register ? "new-password" : "current-password"} required /></label>
          {register && <p className={styles.help} id="password-help">Use at least 12 characters.</p>}
          {error && <p role="alert" className={styles.error}>{error}</p>}
          <button className={`primary ${styles.submit}`} disabled={pending}>
            {pending ? (register ? "Creating Account…" : "Signing In…") : (register ? "Create Account" : "Sign In")}
            {pending ? <LoaderCircle className={styles.spinner} aria-hidden="true" size={18} /> : <ArrowRight aria-hidden="true" size={18} />}
          </button>
        </form>
        <button type="button" className={styles.switch} disabled={pending}
          onClick={() => { setRegister(!register); setError(""); }}>
          {register ? "Back to Sign In" : "Create an Account"}
        </button>
      </section>
    </main>
  );
}
