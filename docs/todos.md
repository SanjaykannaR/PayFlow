# PayFlow AI implementation checklist

Work through one phase at a time. Record verification results, failures, and blockers under the relevant phase. Check off an item once its work and applicable verification are complete.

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
- Redis was healthy in Docker Desktop and returned `PONG`. The installed Windows PostgreSQL service was listening on port 5432. Migration and integration verification used a separate temporary cluster because the project's database credentials for the installed service are not configured.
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

- [ ] Connect FastAPI and CrewAI to tenant-scoped MCP tools for receivables context and reminder drafting.
- [ ] Build reminder review and human approval for the exact recipient and draft revision.
- [ ] Queue approved email with idempotency and reconcile uncertain delivery outcomes.
- [ ] Recheck the persisted actor's current tenant membership and role when a BullMQ job executes. Test revoked permissions and cross-tenant jobs.
- [ ] Add AI execution history and audit trails for tool calls, approvals, and delivery.
- [ ] Test approval invalidation, paid and disputed invoice handling, duplicate-send prevention, and delivery with the test mail adapter.

## Phase 6 — Release verification and contest demo

- [ ] Deploy staging and load synthetic demo data.
- [ ] Document setup, migrations, seeding, test commands, and recovery.
- [ ] Run Jest, Vitest, Python tests, and Playwright against the assembled stack.
- [ ] Verify invoice issuance, partial payment, updated analytics, and approved reminder delivery in the demo.
- [ ] Record release verification results and remaining limitations.
