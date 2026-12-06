# Local development

Requirements are Node.js 24 or newer, pnpm 11.25.0, Python 3.12 or 3.13 with uv, and Docker Compose with a running Docker engine. CI uses Python 3.12.

From the repository root, copy `.env.example` to `.env` before starting services. The example credentials are for local development. Keep the PostgreSQL password and the password in `DATABASE_URL` in sync.

```sh
pnpm install --frozen-lockfile
uv sync --locked --project services/ai
docker compose up -d --wait
pnpm db:migrate
pnpm build
pnpm typecheck
```

Generate a development-only Better Auth secret and paste it into the ignored `.env` file as `BETTER_AUTH_SECRET`.

```sh
node -p "require('node:crypto').randomBytes(32).toString('hex')"
```

Identity email uses `SMTP_URL` and `IDENTITY_EMAIL_FROM`. The example values point to Mailpit. Open http://127.0.0.1:8025 to read verification and organization invitation emails. Configure a real SMTP relay and sender for deployed environments.

For optional Overview financial insights, set the same unique `OVERVIEW_INSIGHTS_SECRET` of at least 32 characters for the backend and AI service. Use the configured `COLLECTIONS_AI_URL` and `GROQ_API_KEY`. Restart the two services after setting the secret. Owners and admins can request insights from the Overview. Other dashboard data remains available while the AI service is unavailable.

Reminder delivery uses the same SMTP relay and `REMINDER_EMAIL_FROM`, falling back to `IDENTITY_EMAIL_FROM`. Set `REDIS_URL` to start the BullMQ worker. PostgreSQL retains queued intents during Redis outages. For an uncertain delivery, use the invoice page to look up the Message-ID, check the SMTP provider logs, and record the confirmed outcome with its reference.

Run each application in a separate terminal. Keep `BETTER_AUTH_URL` aligned with the public auth origin.

| Application | Command | Local URL |
| --- | --- | --- |
| Frontend | `pnpm dev:frontend` | http://localhost:3000 |
| Backend | `pnpm dev:backend` | http://localhost:3001/api/v1/health |
| AI service | `uv run --locked --project services/ai --env-file .env uvicorn payflow_ai.main:app --app-dir services/ai/src --port 8000` | http://localhost:8000/health |

Open http://localhost:3000/workspace to sign in or create a PayFlow account. The frontend proxies auth requests to the backend. For a custom backend address, export `BETTER_AUTH_URL` in the frontend process environment before starting development or building for production, and set the same value at runtime. For a custom frontend address, set `FRONTEND_ORIGIN` in the backend environment to the browser's exact origin.

The API serves OpenAPI JSON at http://localhost:3001/api/v1/docs-json. Use `docker compose ps` to check PostgreSQL and Redis health. Run `docker compose down` to stop the dependencies while preserving local data.

## Invoice intake and recurring drafts

Manual entry, CSV import, attachments, and generated PDFs work with the frontend, NestJS, and PostgreSQL. The invoice directory includes a CSV template. Use one record per line item and repeat the `invoiceKey` across lines in the same invoice. Use integer paise for prices and discounts, and basis points for GST rates. For example, 18% is 1800 basis points.

For AI-assisted intake, set the same `INVOICE_EXTRACTION_SECRET` of at least 32 characters in NestJS and FastAPI. Use a different value from `BETTER_AUTH_SECRET`. Start the AI service at `COLLECTIONS_AI_URL` and configure `GROQ_API_KEY`, `GROQ_MODEL` for searchable PDFs, and `INVOICE_VISION_MODEL` for images and scanned PDFs. Owners and admins explicitly confirm that the configured provider may process the invoice, review and edit the proposed fields, and confirm again to create a draft. Extraction accepts PDFs of up to three pages, PNGs, and JPEGs, with a 2 MB file limit. The same byte limit applies to invoice attachments. [Groq vision documentation](https://console.groq.com/docs/vision)

The NestJS recurring invoice poller checks schedules every 30 seconds against the UTC calendar date. Monthly, quarterly, and annual schedules preserve the selected day where the calendar permits. Each completed occurrence creates one draft and advances the schedule in a single transaction. Changes to a schedule must use a date after the last completed occurrence. A revoked write role, archived customer, or closed source invoice pauses the schedule. Opening the source invoice shows the most recent generated draft.

## Payments workspace

Apply migrations through `0014_payments_workspace.sql` before starting the API. As an owner or admin, open **Payments** to record a receipt against a customer and optionally apply it to open invoices. Open the payment detail to allocate available credit, download a PDF receipt, attach evidence, or reverse the receipt with a reason. An external reference stays reserved after reversal to guard against recording the same transaction again.

For the browser workflow test, set `PAYFLOW_TEST_PAYMENTS_BROWSER=1` and `TEST_FRONTEND_URL`, then run `pnpm --filter @payflow/backend test:receivables`. Set `PAYFLOW_TEST_BROWSER_CHANNEL=chrome` to use an installed Chrome when the bundled Chromium is unavailable.

## Reconciliation workspace

Apply migrations through `0015_bank_reconciliation.sql`. Open **Reconciliation**, upload the [synthetic bank statement](../../apps/backend/test/fixtures/synthetic-bank-statement.csv), and choose a source label. Map the date, amount, reference, narration, and direction columns. Select `DD/MM/YYYY` for this fixture, preview the statement, and import. Select a bank row to review its suggestions and history. Owners and admins can confirm a link, allocate a new receipt, reject a suggestion, exclude a row, or unmatch with a reason.

Run `pnpm --filter @payflow/backend test:reconciliation` against a disposable migrated stack. Set `TEST_FRONTEND_URL` and `PAYFLOW_TEST_RECONCILIATION_BROWSER=1` to exercise the browser flow.

## Risk Intelligence workspace

Apply migrations through `0016_risk_intelligence.sql` before starting the API. The NestJS process evaluates due assessments every 15 seconds. Existing active customers are queued by the migration. Use **Risk Intelligence** to review the dashboard and open a customer assessment. Owners and admins can refresh an assessment or configure organization thresholds. Historic trend points accumulate as assessments are saved.

To enable **Explain with AI**, set the same `RISK_INSIGHTS_SECRET` of at least 32 characters in NestJS and FastAPI, configure the existing `GROQ_API_KEY` in FastAPI, and point `COLLECTIONS_AI_URL` at the FastAPI service. The explanation agent receives qualitative factors and approved action IDs.

Run `pnpm --filter @payflow/backend test:risk` against a disposable migrated stack. Use `PAYFLOW_RISK_SCHEDULER=0` on the test API to let the suite dispatch due jobs at controlled times. Set `TEST_FRONTEND_URL` and `PAYFLOW_TEST_RISK_BROWSER=1` for the browser test. The Python suite exercises grounded agent responses using a mock.

## AI Collection demonstration

Apply migrations through `0018_approval_center.sql`, seed the synthetic demo organization, and start NestJS, the FastAPI service, Redis, and Mailpit. Set `COLLECTIONS_AI_URL` in NestJS and `COLLECTIONS_MCP_URL` in FastAPI. Configure the AI service's existing `GROQ_API_KEY`. Keep `REMINDER_SANDBOX_ONLY=1` for local mail delivery and use a synthetic `.test` recipient.

1. Open **AI Collection → Collection Queue** as an owner or admin and select an overdue synthetic invoice.
2. Choose English or Tamil and run the agent, or schedule a draft-only follow-up for today. Open **Reminder Drafts** to review the risk-informed reminder and recommended follow-up date.
3. Open the draft's **Approval Center** request and review the exact recipient and message. **Approve and queue** authorizes the action. Refresh the detail page to see the execution result, then inspect **Communications** and Mailpit for the delivery.
4. Open **Agent Activity** and expand the run. The history records scoped MCP calls, the approval request, human approval, delivery, and any provider-reported token counts.

Run `pnpm --filter @payflow/backend test:collection-workspace` against a disposable migrated API. This demonstration uses the real MCP endpoint, a simulated model plan, and a sandbox email adapter. Set `TEST_FRONTEND_URL` and `PAYFLOW_TEST_COLLECTION_BROWSER=1` to exercise approval and delivery through Chromium. Set `PAYFLOW_COLLECTION_SCHEDULER=0` on the test API so the integration suite can dispatch jobs deterministically. The separate **Live Groq drafting** workflow exercises the configured provider and Mailpit.

## Approval Center demonstration

In **Payments**, open a synthetic receipt and request a reversal with a reason. Sign in as a different owner or admin in the same organization and open **Approvals**. Review the receipt and balance snapshot, then choose **Approve and queue**. Refresh the request to see its execution outcome and history. Open the linked payment to confirm the reversal and check that the invoice balance was restored.

Run `pnpm --filter @payflow/backend test:approvals` against a disposable migrated stack. The Approval Center worker runs by default in NestJS. Set `PAYFLOW_APPROVAL_WORKER=0` on the test API to let tests dispatch work deterministically. The Payments browser test uses two authenticated browser contexts and verifies the sidebar count, queued status, worker outcome, and restored balance.

## Action Center demonstration

Apply migrations through `0019_action_center.sql`. Open **Workspace → Action Center** in a synthetic organization. Issue an invoice with a past due date and open its task from the List or Kanban view. Assign it, mark it in progress, and review the assignee notification. Record a payment that settles the invoice and reopen the task to verify its automatic resolution and history.

Under **Seven-day cash plan**, enter confirmed available cash and planned outflows. The dashboard estimates a period-end shortage from those inputs, net receipts recorded since the snapshot, and expected receivables. Refresh the cash snapshot when it is more than 24 hours old.

To enable AI recommendations, set the same `RISK_INSIGHTS_SECRET` in NestJS and FastAPI and use the existing Groq configuration. Run `pnpm --filter @payflow/backend test:action-center` against a disposable migrated database. Set `TEST_FRONTEND_URL` and `PAYFLOW_TEST_ACTION_BROWSER=1` for Chromium coverage. The refresh worker is enabled by default. Set `PAYFLOW_ACTION_WORKER=0` in deterministic tests that call the projector directly.

## Windows PostgreSQL with Docker Desktop Redis

If the installed PostgreSQL service owns port 5432, use it for the application database and start Redis and Mailpit in Docker Desktop. In pgAdmin or psql, connect as a local PostgreSQL administrator. Create a login role for PayFlow with a local password and a dedicated database owned by that role. Set `DATABASE_URL` in the repository's ignored `.env` to that database, using a URL-encoded password if needed. Generate and set `BETTER_AUTH_SECRET` as shown above. Keep `POSTGRES_PASSWORD` set in `.env` for Compose interpolation.

```powershell
docker compose up -d --wait redis mailpit
docker compose exec -T redis redis-cli ping
pnpm db:migrate
pnpm dev:backend
```

## Identity integration test

Start the backend against a disposable local database with the migrations applied and start Mailpit. From the repository root, run `pnpm --filter @payflow/backend test:identity`. The suite uses the local auth URL and creates and removes synthetic accounts and organizations. It checks sessions, cross-tenant access, member permissions, and verified invitation acceptance using links retrieved from Mailpit. Set `TEST_MAILPIT_URL` if the inbox uses an address other than `http://127.0.0.1:8025`.

Start the frontend and set `TEST_FRONTEND_URL` to its origin before running the suite to include the authenticated workspace test. This test covers the guest redirect, registration through the frontend, organization creation and selection, and session invalidation after sign-out.

Run `pnpm --filter @payflow/backend test:customers` with the built backend running against the same disposable database and Mailpit. The customer suite checks validation, tenant and role boundaries, duplicate conflicts, transactional CSV import, profile metrics, promises, and archival. Set `PAYFLOW_TEST_CUSTOMER_BROWSER=1` and `TEST_FRONTEND_URL` to also test CSV import and download, profile edits, responsive tabs, and invoice due-date suggestions with Playwright Chromium.

## Release test commands

The backend suites use Node's built-in test runner. Run `test:delivery-state` after migrating the disposable database and before starting the queue worker. Run the remaining backend suites against the running stack. Set `TEST_FRONTEND_URL` and `TEST_MAILPIT_URL` so the integration suites cover the workspace proxy and email delivery.

```sh
pnpm --filter @payflow/backend test:delivery-state
pnpm --filter @payflow/backend test:identity
pnpm --filter @payflow/backend test:customers
pnpm --filter @payflow/backend test:receivables
pnpm --filter @payflow/backend test:collections
PYTHONPATH=services/ai/src uv run --locked --project services/ai python -m unittest discover -s services/ai/tests
```

On PowerShell, set `$env:PYTHONPATH = 'services/ai/src'` before running the `uv` command. Set `PAYFLOW_TEST_INVOICE_BROWSER=1` and `TEST_FRONTEND_URL` to verify the invoice register, filters, detail, and mobile layout through Playwright. The invoice extraction tests use mocked provider responses.

## Release demo with live Groq

The **Release demo with live Groq** GitHub Actions workflow uses the `GROQ_API_KEY` Actions secret and disposable PostgreSQL, Redis, and Mailpit services. Push the release candidate to `codex/groq-smoke` to trigger it from a development branch. The Actions UI can dispatch the workflow once it is available on the default branch. The test seeds demo data twice, issues a synthetic invoice, records a partial payment, and checks the updated balance in the desktop workspace. Chromium approves the generated draft and queues delivery in the mobile invoice view. Mailpit verifies exactly one email with the approved subject and body.

To run the same check locally, start the three applications and Docker services as above and set `TEST_FRONTEND_URL` and `TEST_MAILPIT_URL` to their loopback origins. Start the Python service with `GROQ_API_KEY` in its environment. Use a disposable database for this test.

```sh
pnpm --filter @payflow/backend exec playwright install chromium
PAYFLOW_TEST_LIVE_GROQ=1 pnpm --filter @payflow/backend test:collections:live
```

On PowerShell, set `$env:PAYFLOW_TEST_LIVE_GROQ = '1'` before the test command. If a run fails, check the migration and service health steps first. For a drafting failure, inspect the run history and verify Groq credentials and quota. For a delivery failure, check Redis and Mailpit. Reconcile an uncertain delivery using its Message-ID before attempting another send. To reset a disposable local run, stop the apps and run `docker compose down`; use `docker compose down -v` only to discard the disposable test volumes.

## Phase 3 receivables

Run `pnpm --filter @payflow/backend test:receivables` against the built backend with migrations and Mailpit running. The suite covers invoice issuance, payment idempotency and concurrency, and dispute history.

The workspace exposes customer management at `/workspace/customers` and invoices, payments, and disputes at `/workspace/invoices`. The invoice screen records a payment against its selected invoice. The payments API also accepts a single payment split across multiple issued invoices for the same customer.

Set `DEMO_OWNER_PASSWORD` to a development-only password of at least 12 characters in the ignored `.env`, then run `pnpm --filter @payflow/backend seed:receivables` against the loopback backend. Sign in as `receivables-demo@example.test` and switch between the two demo organizations. Each tenant has an open, overdue, partially paid, and disputed invoice. Re-running the seed reuses organizations, customers, invoice numbers, and payment keys. The same password is required on reruns. Use Mailpit for the synthetic recipient.
