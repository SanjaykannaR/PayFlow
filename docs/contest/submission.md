# PayFlow AI — Autonomous Receivables and Financial Intelligence Platform

- [Live demo](https://payflow-contest-web.onrender.com/sign-in)
- [GitHub repository](https://github.com/SanjaykannaR/PayFlow)
- [Full demo video (MP4)](../../payflow-full-demo.mp4)

## Project overview

PayFlow AI helps Indian MSMEs see what customers owe, prioritize overdue invoices, and forecast incoming cash. It brings invoices, partial payments, reconciliation, disputes, and reporting into one organization-scoped workspace.

Its AI collection agent uses authorized receivables data to draft a reminder for an overdue invoice. A human reviews the exact message and recipient before delivery can be authorized. Risk scores and cash forecasts use deterministic calculations, and the audit trail records financial changes and approval decisions.

## Five-minute demo

1. **Overview.** Sign in with the provided read-only demo account and select **Demo Sahyadri Precision Works**. Review outstanding balances, aging, and overdue invoices.
2. **Customer and risk.** Open **Konkan Pump Services**, review its invoice and payment history, then open **Risk Intelligence** to see the factors behind a customer’s score.
3. **AI collection.** In the presenter session, open **AI Collection** and show a saved Groq-generated reminder for a synthetic overdue invoice. Open its approval request to show the draft, recipient, and review status.
4. **Financial impact.** Show a partially paid invoice and its remaining balance. Open **Cash Flow** and **Reports** to show how receivables appear in forecasts and reporting.
5. **Controls.** Show **Audit Logs** and explain how organization roles restrict access to financial records and approval actions.

The judge account is read-only. Demo credentials are shared separately. The live deployment uses synthetic data, with external email delivery disabled and live payment processing outside the demo scope.

## How Codex helped

I used Codex to inspect and extend the Next.js frontend, NestJS API, PostgreSQL schema, and Python AI service. Codex helped implement the reporting and approval workflows, add tenant and role checks, and write integration tests for payment balances, authorization, and audit events. It also helped diagnose CI and Render deployment failures, verify live Google sign-in and AI reminder drafting, and prepare the architecture documentation and repeatable demo setup.

## Verification

The deployed app passed live checks for password login, linked Google sign-in, and AI reminder drafting. [Baseline checks passed on `main`](https://github.com/SanjaykannaR/PayFlow/actions/runs/50586629501).
