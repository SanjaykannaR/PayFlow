# PayFlow AI implementation checklist

Work through one phase at a time. Record verification results, failures, and blockers under the relevant phase. Check off an item once its work and applicable verification are complete.

## Resume here

- Phases 1–4 are complete. The implementation and UI refresh are on [`sanjay`](https://github.com/SanjaykannaR/PayFlow/tree/sanjay) at commit `45ad6d0`.
- Resume with Phase 5, AI collections and audit. Start by defining the tenant-scoped MCP tools for reading receivables and drafting reminders. Keep human approval tied to the exact recipient and draft before delivery.
- Local verification for this checkpoint passed the production build, 14 tests, and Chrome checks for desktop, mobile, and reduced motion. [GitHub Actions passed for this checkpoint](https://github.com/SanjaykannaR/PayFlow/actions/runs/46604901130). See the [local development runbook](runbooks/local-development.md) for startup and demo data.

## Phase 1 — Repository and foundations

- [x] Inspect the workspace and create the agreed project folder structure.
- [x] Document requirements and milestones in AGENTS.md.
- [x] Initialize the pnpm workspace and Python project with setup commands and lockfiles.
- [x] Document architecture decisions for tenant isolation, money, job idempotency, and AI approvals.
- [x] Define the initial PostgreSQL schema and versioned OpenAPI contracts.
- [x] Set up Docker Compose, environment templates, health checks, and GitHub Actions.
- [x] Verify local startup and the initial database migration.
- [x] Confirm the baseline workflow passes on GitHub Actions.

### Phase 1 verification

- Frozen pnpm install, locked uv sync, production builds, and TypeScript checks passed.
- Docker Compose reported PostgreSQL and Redis healthy. The initial migration applied and a second run succeeded. PostgreSQL confirmed the organizations table exists.
- HTTP smoke checks passed for the frontend, NestJS health, OpenAPI JSON, and FastAPI health.
- The first pnpm install flagged dependency build scripts. Explicit esbuild and telemetry-script settings resolved it. The first migration omitted the PostgreSQL namespace. Exporting the Drizzle schema and regenerating the migration resolved it.
- The first hosted run failed because pnpm was unavailable during Node setup. Installing pnpm before cache setup resolved it. [Baseline checks passed](https://github.com/SanjaykannaR/PayFlow/actions/runs/46589285128).

## Phase 2 — Identity and tenancy

- [x] Implement Better Auth email registration, sign-in, sign-out, and PostgreSQL-backed sessions.
- [x] Implement organizations, memberships, and invitations.
- [x] Build the authenticated frontend layout and organization switcher.
- [x] Enforce organization membership and role permissions in the organization API.
- [x] Test role permissions and denied cross-organization reads and writes on the organization API.

### Phase 2 verification

- TypeScript checks and the backend build passed. The identity migration applied to local PostgreSQL, and the integration test passed for registration, session lookup, sign-out and session invalidation, and sign-in.
- The first local run hit a stopped PostgreSQL container. After restarting it, migration verification exposed a schema mismatch. Explicit `payflow` schema qualification and a matching auth connection search path resolved it.
- The Better Auth organization API now uses the existing UUID tenant table. The migration applied twice on native Windows PostgreSQL 18.7 and both identity integration tests passed. The initial organization test expected HTTP 403 for a nonmember update. Better Auth returned HTTP 400 with a specific nonmembership error, which the test now checks.
- Redis was healthy in Docker Desktop and returned `PONG`. Early migration and integration verification used a temporary PostgreSQL cluster. The installed Windows PostgreSQL service on port 5432 was later configured for local development, and the project migrations and backend health check passed.
- The authenticated workspace redirects guests to sign-in, displays the signed-in user's organizations, and persists the selection. The Next.js production build passed with Webpack after a Turbopack worker error in the Windows sandbox. All three integration tests passed against Windows PostgreSQL 18, including the frontend auth proxy and workspace flow. The new test is included in CI.
- Verification and invitation mail reached Docker Desktop Mailpit. The integration suite followed the emailed verification link and checked that the verified recipient could accept the invitation. Redis and Mailpit both reported healthy.
- Worker authorization is tracked with the first tenant-scoped BullMQ processor in Phase 5.

## Phase 3 — Receivables and disputes

- [x] Implement tenant-scoped customer create, list, read, and edit APIs.
- [x] Build customer management in the workspace.
- [x] Implement invoice editing and issuance.
- [x] Record payments and partial allocations transactionally in integer paise.
- [x] Build dispute tracking, status transitions, and history.
- [x] Seed two synthetic MSME organizations with open, overdue, partially paid, and disputed invoices.
- [x] Test exact balances, concurrent allocations, overpayment prevention, retries, and dispute transitions.

### Phase 3 verification

- The customer migration and API passed locally on Windows PostgreSQL 18 with Docker Desktop Mailpit. The tests cover field validation, pagination, owner and admin writes, member and cross-tenant denials, membership revocation, and the OpenAPI cookie contract. The Phase 2 identity tests passed again.
- The first build exposed conflicting Drizzle package instances across workspace packages. The shared database package now supplies the schema and query primitives, and the backend build passes.
- The customer and invoice workspaces passed HTTP integration tests through the Next.js frontend. The first invoice workspace build rejected BigInt literals at the project's TypeScript target. Replacing the literals with a BigInt constant resolved the failure without changing the target.
- Invoice, payment, and dispute migrations and integration tests passed on Windows PostgreSQL 18. The tests covered exact paise, partial payment rollback and replay, concurrent overpayments, tenant isolation, and competing dispute transitions. Demo seed verification used a disposable database and ran the seed twice.

## Phase 4 — Financial intelligence

- [x] Build the dashboard, receivables metrics, and aging views.
- [x] Implement versioned payment risk rules and show the reasons behind each score.
- [x] Build deterministic 7-, 30-, and 60-day forecasts with visible assumptions and disputed amounts.
- [x] Verify calculations against fixed fixtures and review desktop and mobile layouts.

### Phase 4 verification

- Vercel Web Interface Guidelines and the existing DesignLang export informed the design. The receivables suite covers exact balances, aging boundaries, scored risk reasons, disputed balance exclusion, and cumulative forecasts.
- The frontend production build and 14 unit and integration tests passed against disposable Windows PostgreSQL and Docker Mailpit. Chrome review at 1440 px and 390 px checked page width, keyboard focus, forecast disclosure, and invoice navigation. Playwright was used after the Agent Browser executable failed to launch on Windows.
- The workspace visual refresh adds adaptive navigation, a compact settings disclosure, animated charts, and a matching sign-in screen. Chrome review also checks reduced motion at 320 px and Escape-to-close behavior in workspace settings.

## Phase 5 — AI collections and audit

- The [collections contract](architecture/collections.md) defines the MCP tools, approval and delivery transitions, and audit requirements.

- [x] Connect FastAPI and CrewAI to tenant-scoped MCP tools for receivables context and reminder drafting.
- [x] Build reminder review and human approval for the exact recipient and draft revision.
- [x] Queue approved email with idempotency and reconcile uncertain delivery outcomes.
- [x] Recheck the persisted actor's current tenant membership and role when a BullMQ job executes. Test revoked permissions and cross-tenant jobs.
- [x] Add AI execution history and audit trails for tool calls, approvals, and delivery.
- [x] Test approval invalidation, paid and disputed invoice handling, duplicate-send prevention, and delivery with the test mail adapter.

### Phase 5 verification

- The NestJS MCP endpoint and database migration are implemented. The disposable PostgreSQL integration test passed for capability expiry, role changes, tenant isolation, paid invoice rejection, and concurrent draft retries. Migrations applied twice.
- FastAPI reads receivables and saves drafts through MCP. CrewAI uses Groq for generation. The Python suite and FastAPI health check passed on [hosted CI](https://github.com/SanjaykannaR/PayFlow/actions/runs/47032901612). A direct Groq request generated reminder text with synthetic input.
- The organization API can submit collection runs and read their status. The PostgreSQL integration test passed for concurrent idempotent submissions, reconciliation after a lost drafting response, upstream failure, and tenant and role enforcement. Migrations applied twice.
- The [live Groq drafting workflow passed](https://github.com/SanjaykannaR/PayFlow/actions/runs/47034317912). A synthetic invoice submitted through NestJS produced a saved reminder through FastAPI, CrewAI, Groq, and MCP. The test verified the recipient, draft revision, and idempotent replay.
- Local approval verification passed against disposable PostgreSQL. The invoice page rendered the recipient and approval controls, and the API tests covered concurrent approval retries, stale revisions, billing email changes and reversions, ineligible invoices, tenant isolation, and role enforcement. The migration applied twice, and the frontend production build passed with Webpack after the Turbopack build stalled locally.
- Phase 5 passed [Baseline checks](https://github.com/SanjaykannaR/PayFlow/actions/runs/47038066073) and [Live Groq drafting](https://github.com/SanjaykannaR/PayFlow/actions/runs/47038066077) at `c9f678c`. Baseline verified one approved email reached Mailpit through Redis and BullMQ, along with concurrent duplicate submissions, cross-tenant jobs, role revocation, paid and disputed invoices, invalidated approvals, and recovery from ambiguous or interrupted delivery. The live test generated and saved a synthetic reminder through Groq.

## Phase 6 — Release verification and contest demo

- The hosted release demo uses a fresh stack on GitHub Actions with a seeded synthetic dataset. A persistent staging deployment remains open until a hosting target is selected.

- [ ] Deploy staging and load synthetic demo data.
- [ ] Document setup, migrations, seeding, test commands, and recovery.
- [ ] Run Jest, Vitest, Python tests, and Playwright against the assembled stack.
- [x] Verify invoice issuance, partial payment, updated analytics, and approved reminder delivery in the demo.
- [ ] Record release verification results and remaining limitations.

### Phase 6 verification

- [Baseline checks](https://github.com/SanjaykannaR/PayFlow/actions/runs/47040400638) and the [release demo](https://github.com/SanjaykannaR/PayFlow/actions/runs/47040400278) passed at `0f4f171`. The hosted stack replayed the synthetic seed, verified the outstanding balance moved from 30,003 to 20,003 paise after partial payment, and used Chromium to review and send an approved reminder. Mailpit verified one matching email. The first release run reached Mailpit and exposed normal SMTP CRLF conversion; the test now normalizes line endings before comparing message text.
- The repository runs backend tests with Node's test runner, Python tests with `unittest`, and the browser demo with Playwright. Jest and Vitest suites are still absent. Hosted verification is disposable and uses Mailpit. Persistent staging and staging mail configuration remain open.
