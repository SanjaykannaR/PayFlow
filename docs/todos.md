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
- [ ] Confirm the baseline workflow passes on GitHub Actions.

### Phase 1 verification

- Frozen pnpm install, locked uv sync, production builds, and TypeScript checks passed.
- Docker Compose reported PostgreSQL and Redis healthy. The initial migration applied and a second run succeeded. PostgreSQL confirmed the organizations table exists.
- HTTP smoke checks passed for the frontend, NestJS health, OpenAPI JSON, and FastAPI health.
- The first pnpm install flagged dependency build scripts. Explicit esbuild and telemetry-script settings resolved it. The first migration omitted the PostgreSQL namespace. Exporting the Drizzle schema and regenerating the migration resolved it.
- GitHub Actions is configured and remains pending its first hosted run.

## Phase 2 — Identity and tenancy

- [ ] Implement Better Auth sign-in, sessions, organizations, and invitations.
- [ ] Build the authenticated frontend layout and organization switcher.
- [ ] Enforce organization membership and role permissions in the API and worker.
- [ ] Test role permissions and denied cross-organization reads and writes.

## Phase 3 — Receivables and disputes

- [ ] Build customer management, invoice editing, and invoice issuance.
- [ ] Record payments and partial allocations transactionally in integer paise.
- [ ] Build dispute tracking, status transitions, and history.
- [ ] Seed two synthetic MSME organizations with open, overdue, partially paid, and disputed invoices.
- [ ] Test exact balances, concurrent allocations, overpayment prevention, retries, and dispute transitions.

## Phase 4 — Financial intelligence

- [ ] Build the dashboard, receivables metrics, and aging views.
- [ ] Implement versioned payment risk rules and show the reasons behind each score.
- [ ] Build deterministic 7-, 30-, and 60-day forecasts with visible assumptions and disputed amounts.
- [ ] Verify calculations against fixed fixtures and review desktop and mobile layouts.

## Phase 5 — AI collections and audit

- [ ] Connect FastAPI and CrewAI to tenant-scoped MCP tools for receivables context and reminder drafting.
- [ ] Build reminder review and human approval for the exact recipient and draft revision.
- [ ] Queue approved email with idempotency and reconcile uncertain delivery outcomes.
- [ ] Add AI execution history and audit trails for tool calls, approvals, and delivery.
- [ ] Test approval invalidation, paid and disputed invoice handling, duplicate-send prevention, and delivery with the test mail adapter.

## Phase 6 — Release verification and contest demo

- [ ] Deploy staging and load synthetic demo data.
- [ ] Document setup, migrations, seeding, test commands, and recovery.
- [ ] Run Jest, Vitest, Python tests, and Playwright against the assembled stack.
- [ ] Verify invoice issuance, partial payment, updated analytics, and approved reminder delivery in the demo.
- [ ] Record release verification results and remaining limitations.
