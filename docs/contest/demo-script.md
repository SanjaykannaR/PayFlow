# Five-minute contest demonstration

## Start and reset

Use Windows PowerShell from the repository root. Copy `.env.example` to `.env`, set `BETTER_AUTH_SECRET`, `DEMO_OWNER_PASSWORD` to a development-only password of at least 12 characters, and keep SMTP pointed at Mailpit. The reset script removes only the named `payflow-demo` Compose project's containers and volumes. It intentionally requires a confirmation variable.

```powershell
$env:PAYFLOW_DEMO_RESET_CONFIRM = 'reset-payflow-demo'
./scripts/reset-demo.ps1
```

The isolated demo uses `http://localhost:3010/workspace`, API `http://127.0.0.1:3011`, and Mailpit `http://127.0.0.1:18025`. The seed creates two synthetic organizations with open, overdue, partial-payment, and disputed invoices. In the Sahyadri organization it prepares four demo roles.

| Role | Sign-in email |
| --- | --- |
| Organization owner | `receivables-demo@example.test` |
| Finance manager | `finance-demo@example.test` |
| Accountant | `accountant-demo@example.test` |
| Read-only viewer | `viewer-demo@example.test` |

All demo accounts use the `DEMO_OWNER_PASSWORD` value from `.env`. It is never included in the repository. These seeded roles are for the isolated synthetic demo only. Do not reuse the password elsewhere.

## Five-minute flow

### 0:00–0:40 — Overview

Sign in as the organization owner and select **Demo Sahyadri Precision Works**. Point out the overdue, open, partially paid, and disputed receivables in Overview, with their period filters and drill-downs. Explain that amounts are ledger-backed INR values.

### 0:40–1:20 — Customer and invoice

Open **Customers**, select **Konkan Pump Services**, and review payment terms and recent activity. Open **Invoices**, select `DEMO-OVERDUE`, and show the balance and due date. Then visit **Risk Intelligence** and explain the deterministic score factors and assessment date.

### 1:20–2:30 — AI draft and human approval

If `GROQ_API_KEY` and the FastAPI service are configured, request a collection draft for the overdue invoice. Review the run history and scoped MCP calls, edit the proposed message, and submit it for approval. Use a second seeded owner/admin account for reviewer flows when the scenario requires two people. Approve the exact draft revision and recipient.

If a live AI provider is unavailable, describe that integration as disabled. Do not substitute generated or fabricated provider output in the contest demonstration. The repository integration suite covers a deterministic simulated plan separately.

### 2:30–3:20 — Sandbox delivery and dispute

Confirm that the recipient is an `example.test` address. Queue the approved email and open Mailpit to show the message. Open **Disputes** and show how a partial dispute constrains follow-up and forecast exposure. No external email is sent by the demo reset setup.

### 3:20–4:10 — Payment and reconciliation

Open **Payments** and record a small synthetic partial payment against a separate open invoice. Show the remaining balance and receipt. For reconciliation, use the repository's [synthetic CSV fixture](../../apps/backend/test/fixtures/synthetic-bank-statement.csv), inspect the preview, and explain how matching is reviewed before it affects the ledger. The fixture is independent of the seeded invoices, so present it as a separate demonstration record.

### 4:10–5:00 — Cash, reports, team, and audit

Open **Cash Flow** and describe its deterministic scenarios and assumptions. Open **Reports** to compare periods or export a report. Show the role distribution in **Team Management**, then open **Audit Logs** to trace the invoice, approval, delivery, payment, and membership events. Explain which settings are active and which are explicitly unavailable.

## Reset and recovery

Rerunning `scripts/reset-demo.ps1` discards only the isolated `payflow-demo` database and cache volumes and recreates the synthetic seed. It does not reset the default `payflow` Compose project. Stop the hidden demo API/frontend processes through their process IDs or restart the workstation after a session. For normal development, use the default `docker compose` project and its separate local-development instructions.

## Codex contribution disclosure

Codex was used as an implementation and review assistant for workspace features, API and database changes, documentation, and automated test authoring. The contest readiness audit used repository inspection, CI configuration, local migrated test services, API integration tests, and Playwright workflows. This disclosure does not replace human verification of requirements, generated code, provider behavior, or deployment security.
