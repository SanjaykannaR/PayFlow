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

Reminder delivery uses the same SMTP relay and `REMINDER_EMAIL_FROM`, falling back to `IDENTITY_EMAIL_FROM`. Set `REDIS_URL` to start the BullMQ worker. PostgreSQL retains queued intents during Redis outages. For an uncertain delivery, use the invoice page to look up the Message-ID, check the SMTP provider logs, and record the confirmed outcome with its reference.

Run each application in a separate terminal. Keep `BETTER_AUTH_URL` aligned with the public auth origin.

| Application | Command | Local URL |
| --- | --- | --- |
| Frontend | `pnpm dev:frontend` | http://localhost:3000 |
| Backend | `pnpm dev:backend` | http://localhost:3001/api/v1/health |
| AI service | `uv run --locked --project services/ai --env-file .env uvicorn payflow_ai.main:app --app-dir services/ai/src --port 8000` | http://localhost:8000/health |

Open http://localhost:3000/workspace to sign in or create a PayFlow account. The frontend proxies auth requests to the backend. For a custom backend address, export `BETTER_AUTH_URL` in the frontend process environment before starting development or building for production, and set the same value at runtime. For a custom frontend address, set `FRONTEND_ORIGIN` in the backend environment to the browser's exact origin.

The API serves OpenAPI JSON at http://localhost:3001/api/v1/docs-json. Use `docker compose ps` to check PostgreSQL and Redis health. Run `docker compose down` to stop the dependencies while preserving local data.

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

Run `pnpm --filter @payflow/backend test:customers` with the built backend running against the same disposable database and Mailpit. The customer suite checks validation, role and tenant boundaries, and cursor pagination.

## Live Groq drafting check

The **Live Groq drafting** GitHub Actions workflow uses the `GROQ_API_KEY` Actions secret and runs against disposable PostgreSQL and Mailpit services. Push the code to `codex/groq-smoke` to trigger it while the workflow is on a development branch. The Actions UI can dispatch the workflow once it is available on the default branch. The check creates a synthetic invoice through the authenticated API, waits for a saved draft, and verifies that replaying the submission reuses the run.

## Phase 3 receivables

Run `pnpm --filter @payflow/backend test:receivables` against the built backend with migrations and Mailpit running. The suite covers invoice issuance, payment idempotency and concurrency, and dispute history.

The workspace exposes customer management at `/workspace/customers` and invoices, payments, and disputes at `/workspace/invoices`. The invoice screen records a payment against its selected invoice. The payments API also accepts a single payment split across multiple issued invoices for the same customer.

Set `DEMO_OWNER_PASSWORD` to a development-only password of at least 12 characters in the ignored `.env`, then run `pnpm --filter @payflow/backend seed:receivables` against the loopback backend. Sign in as `receivables-demo@example.test` and switch between the two demo organizations. Each tenant has an open, overdue, partially paid, and disputed invoice. Re-running the seed reuses organizations, customers, invoice numbers, and payment keys. The same password is required on reruns. Use Mailpit for the synthetic recipient.
