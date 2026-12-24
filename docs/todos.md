# PayFlow AI implementation checklist

Work through one phase at a time. Record verification results, failures, and blockers under the relevant phase. Check off an item once its work and applicable verification are complete.

## Resume here

- The free contest demo is live on Render, with Neon for synthetic data and Groq for AI drafting. See [Hosted contest demo verification](#hosted-contest-demo-verification) for the verified login and AI results. [Open PayFlow AI](https://payflow-contest-web.onrender.com/sign-in)
- Workspace QA fixes landed on `main` at `b73b69e`. [GitHub Actions Baseline checks #31](https://github.com/SanjaykannaR/PayFlow/actions/runs/49987438989) passed on `main` for that commit. See [Browser QA fixes and demo verification](#browser-qa-fixes-and-demo-verification) for the scope and local test results.
- **16 December 2026 checkpoint:** Commit `fdbb902` is on `main`. The Settings module, contest audit documentation, synthetic role accounts, guarded demo reset script, and audit fixes are committed. `pnpm build`, `pnpm typecheck`, migrations, and the Settings API integration test passed locally. Hosted CI for `fdbb902` has not yet run. See the [contest readiness report](contest/readiness-report.md) for the full audit evidence and blockers.
- Production deployment, persistent staging, application-wide rate limits, AI spend limits, live banking/payment integrations, and Python 3.12 local verification remain open. Do not mark production readiness complete.

- The 9 December 2026 working-tree review found 12 of 16 workspace modules implemented, three partially implemented, and one pending. The [workspace inventory](#workspace-expansion) includes local changes through Disputes. This review checked source, routes, migrations, and test coverage. The test results below belong to their recorded checkpoints.
- The 6 December 2026 checkpoint on `sanjay` builds on `aba8292` (Expand PayFlow workspace and receivables management). It includes Payments, Bank Reconciliation, Risk Intelligence, AI Collection, the Approval Center, and the Action Center. Apply migrations `0014` through `0019_action_center.sql` when upgrading from the previous workspace checkpoint.
- The checkpoint passed 43 Node tests, including the Chromium workflows, and two Action Center Python tests. PostgreSQL migration and replay, TypeScript checks, the Next.js Webpack production build, and worker smoke tests also passed. Windows Application Control blocked four existing Python suites during import.
- The latest recorded hosted checkpoint is `68ca25e`. Its [baseline checks](https://github.com/SanjaykannaR/PayFlow/actions/runs/47047282179) and [live release demo](https://github.com/SanjaykannaR/PayFlow/actions/runs/47047281659) passed. Hosted verification of the current expansion is pending.
- Workflow Automation adds migration `0020_workflows.sql`. Apply it before starting the upgraded backend. [Workflow contract](architecture/workflows.md)
- Cash Flow Intelligence adds migration `0021_cash_flow.sql`. Apply it before starting the upgraded backend. [Cash Flow contract](architecture/cash-flow.md)
- Payment Dispute Management adds migration `0022_dispute_management.sql`. Apply it before starting the upgraded backend. [Dispute contract](architecture/disputes.md)
- Open release work includes hosted verification, persistent staging, live invoice extraction and AI recommendations, Redis-backed reminder delivery, and the Jest/Vitest suites from the original test plan. See the [workspace module checklist](architecture/workspace-expansion.md#module-checklist) and the [local runbook](runbooks/local-development.md).

## Current codebase

PayFlow AI helps Indian MSMEs manage receivables from invoice issuance and partial payment through risk review, dispute resolution, and approved collections.

| Layer | Implementation |
| --- | --- |
| Frontend | `apps/frontend` uses Next.js App Router, React, TypeScript, Tailwind CSS, CSS modules, and Lucide. Workspace views load organization-scoped API data. shadcn/ui, TanStack Query, and Recharts remain part of the proposed stack. |
| API and jobs | `apps/backend` is the NestJS modular monolith. Better Auth handles sessions, organization memberships, roles, and invitations. Business APIs live under `/api/v1/orgs/:orgId`, with OpenAPI at `/api/v1/docs-json`. NestJS runs recurring invoice, risk assessment, collection, approval, Action Center, and workflow workers. BullMQ coordinates email delivery. |
| Data | `packages/db` holds the PostgreSQL/Drizzle schema and migrations through `0029_organization_preferences_defaults.sql`. Tenant-owned queries and relationships carry organization scope. Money uses integer INR paise. Workflow events and receivables refresh signals commit with the financial operations that produce them. |
| AI | `services/ai` serves FastAPI with CrewAI and scoped MCP tools for collections. The implemented provider is Groq. The service also generates optional aggregate Overview commentary and suggests fields from invoice PDFs and images. Reviewed intake creates drafts through NestJS. Reminder delivery requires human approval of the exact recipient and revision, followed by execution-time eligibility and permission checks. |
| Infrastructure and tests | Local Compose runs PostgreSQL, Redis, and Mailpit. TypeScript uses pnpm workspaces and Python uses uv. GitHub Actions defines baseline checks and an opt-in live Groq demo. Current suites use Node's test runner, Python `unittest`, and Playwright inside backend tests. |

## Workspace expansion

The workspace has 16 dedicated modules backed by organization-scoped APIs. Foundations and identity/tenancy are tracked separately in Phases 1 and 2.

| Workflow | Available now | Open work |
| --- | --- | --- |
| Action Center | Responsive workspace with nine task categories, deterministic priorities, List and Kanban views, assignment and progress tracking, notifications, history, and seven-day cash planning. Tasks resolve when source conditions clear. | Hosted verification of the recommendation provider. |
| Overview | Date-filtered KPIs and comparisons, trends, aging, risk reasons, priority queues, collection activity, transactions, drill-downs, CSV, and optional audited AI insights. | Hosted verification of the expanded dashboard. |
| Customers | Customer 360, searchable and sortable directory, CSV import/export, contacts, notes, payment promises, archival, and linked history. | Customer documents. |
| Invoices | Searchable register, GST and discounts, independent document and payment states, PDFs, private attachments, CSV intake, reviewed AI extraction, recurring drafts, credits, write-offs, and activity history. | Live extraction verification against the deployment provider. |
| Payments | Dashboard, searchable register, six payment methods, transaction references, multi-invoice allocation, unallocated credit, private evidence, receipt PDFs, CSV export, and audited reversals. Settled invoices invalidate earlier reminders. | Automated processor ingestion is a separate integration. |
| Reconciliation | Mapped bank CSV import, duplicate detection, deterministic suggestions, manual and split matches, existing-payment links, exclusion, notes, and authorized unmatching. | Live bank feeds are outside the CSV workflow. |
| Risk Intelligence | Customer and invoice scores, explicit missing-history ranges, category and trend charts, historical factor breakdowns, configurable thresholds, durable reassessment, and a read-only explanation agent. | Live model verification for the explanation agent. |
| Disputes | Dispute register, evidence attachments, partial claims, lifecycle, correspondence approval, and negotiated resolution history. | Verify dispute assistance against the deployment AI provider. |
| AI Collection | Organization-wide collection queue, English and Tamil reminder drafts, scheduled follow-ups, and agent activity. | Verify the expanded flow with the deployment model and mail transport. |
| Workflows | Rule builder, templates, version history, previews, scheduled and event-driven runs, and approval-gated reminder delivery. | Verify the overdue workflow with the deployment model and Redis-backed delivery. |
| Approval Center | Six request types, immutable versions, role and tenant checks, two-person review for sensitive actions, queued execution, and audited outcomes. | Live Redis-backed email delivery verification. |
| Cash Flow | Confirmed cash, recurring expenses, other income, 7/30/60/90-day scenario forecasts, what-if simulation, and snapshots. | Verify explanations against the deployment AI provider. |

The remaining four modules in the workspace inventory are listed below.

| Module | Status | Available today | Remaining work |
| --- | --- | --- | --- |
| Reports | Implemented with limits | Twelve report views, filters, comparisons, CSV/PDF export, pagination, role checks, and local verification. | Hosted CI for this checkpoint and representative production-volume performance testing remain open. |
| Team Management | Implemented with limits | Organization-scoped team dashboard, member/invitation workflows, role checks, and audit history. | Hosted CI for this checkpoint and deployment verification remain open. |
| Audit Logs | Implemented with limits | Tenant-scoped searchable audit workspace, event detail, filters, export, and write-restricted API. | Durable logging of failed transactions and hosted CI remain open. |
| Settings | Implemented with limits | Organization profile/preferences, validation, service effects, integration status, permissions, and audit events. Local Settings integration test passed. | Several controls are intentionally unavailable. See [Settings scope](architecture/settings.md) and the [readiness report](contest/readiness-report.md). |

See the contracts for [Customer 360](architecture/customers.md#customer-360), [enterprise invoices](architecture/receivables.md#enterprise-invoice-contract), [Payments](architecture/payments.md), [Reconciliation](architecture/reconciliation.md), [Risk Intelligence](architecture/risk-intelligence.md), [Overview](architecture/financial-intelligence.md#overview-dashboard-contract), [AI Collection](architecture/collection-workspace.md), the [Approval Center](architecture/approval-center.md), and the [Action Center](architecture/action-center.md).

### Local repository review before Payments implementation

- Frontend TypeScript check, database and backend TypeScript builds, and the Next.js production build with Webpack passed. All five analytics unit tests passed after rebuilding the database and backend packages.
- The database-backed and browser suites were not rerun during this review. The Docker engine was unavailable. Python verification was blocked by Windows Application Control on the Python 3.12 virtual-environment launcher. The base interpreter referenced by that environment was unavailable and the system Python 3.14 could not load its compiled dependencies.
- The repository has no configured lint command. Live provider checks and staging verification remain open.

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
- Phase 5 verified current tenant membership and role enforcement in the BullMQ delivery worker.

## Phase 3 — Receivables and disputes

- [x] Implement tenant-scoped customer create, list, read, and edit APIs.
- [x] Build customer management in the workspace.
- [x] Implement invoice editing and issuance.
- [x] Record payments and partial allocations transactionally in integer paise.
- [x] Build dispute tracking, status transitions, and history.
- [x] Seed two synthetic MSME organizations with open, overdue, partially paid, and disputed invoices.
- [x] Test exact balances, concurrent allocations, overpayment prevention, retries, and dispute transitions.
- [x] Extend Invoices with GST and discounts, independent document and payment states, credit notes, write-offs, private attachments, and an activity timeline.
- [x] Add invoice PDFs, atomic CSV draft import, recurring drafts, and AI-assisted intake with human verification.
- [x] Build the Payments workspace and API with a dashboard, record and allocate flows, receipts, evidence, CSV export, audited reversals, and reminder invalidation.
- [x] Build Bank Reconciliation with mapped CSV preview, duplicate tracking, explainable scores, confirmed and manual matches, split allocations, exclusions, notes, and audited unmatching.
- [x] Add Payment Dispute Management with case metrics, full and partial claims, private evidence, assigned reviewers, correspondence approval, negotiated resolution, and official MSME escalation guidance.
- [ ] Verify the dispute assistant against the provider configured for deployment.
- [x] Verify the dispute workflow on an isolated PostgreSQL instance. On 9 December 2026 all six Disputes tests passed, including cross-tenant evidence access, approval, partial exposure, negotiated resolution, stale AI briefs, and the mobile and desktop Chromium flow. The full Python suite passed with mocked provider responses.
- [ ] Verify AI-assisted invoice extraction against the provider configured for deployment.

### Phase 3 verification

- Enterprise Invoices passed PostgreSQL integration tests for numbering, batch rollback, document and extraction boundaries, exact GST and ledger adjustments, and concurrent recurring draft generation. The workspace passed Playwright checks for invoice filtering, detail, and a 320 px mobile viewport. The generated sample PDF was rendered and reviewed.
- The customer migration and API passed locally on Windows PostgreSQL 18 with Docker Desktop Mailpit. The tests cover field validation, pagination, owner and admin writes, member and cross-tenant denials, membership revocation, and the OpenAPI cookie contract. The Phase 2 identity tests passed again.
- The first build exposed conflicting Drizzle package instances across workspace packages. The shared database package now supplies the schema and query primitives, and the backend build passes.
- The customer and invoice workspaces passed HTTP integration tests through the Next.js frontend. The first invoice workspace build rejected BigInt literals at the project's TypeScript target. Replacing the literals with a BigInt constant resolved the failure without changing the target.
- Invoice, payment, and dispute migrations and integration tests passed on Windows PostgreSQL 18. The tests covered exact paise, partial payment rollback and replay, concurrent overpayments, tenant isolation, and competing dispute transitions. Demo seed verification used a disposable database and ran the seed twice.
- Payments verification passed on disposable PostgreSQL 18, including fresh migrations, a migration rerun, and an upgrade from a populated legacy payment fixture. Database and backend TypeScript builds, frontend TypeScript checks, the Next.js Webpack production build, and the OpenAPI payment routes passed. Integration tests covered duplicate references, concurrent credit application and reversal, tenant and role restrictions, receipt and evidence access, reporting across a reversal, and stale reminder delivery after an invoice reopened.
- Twenty-three tests passed across analytics, customers, collections, delivery, and receivables. This includes the Chromium Payments workflow for recording credit, settling an invoice, reversing the payment, and checking mobile and desktop layouts. Two identity and proxy tests also passed. The opt-in live Groq demo and Mailpit-dependent invitation test were outside this local run.
- Reconciliation passed PostgreSQL 18 migration and replay checks, OpenAPI route checks, TypeScript checks for all workspace packages, and the Next.js Webpack production build. Twenty-seven tests passed across reconciliation and receivables regression suites, plus two identity and proxy tests. The tests verified malformed and overlapping CSV imports, duplicate and concurrent matching controls, authorization, both unmatch paths, audit evidence, and CSV import through match and unmatch in Chromium at mobile and desktop widths. The live Groq demo was skipped and the Mailpit invitation test was outside the run.

## Phase 4 — Financial intelligence

- [x] Build the dashboard, receivables metrics, and aging views.
- [x] Implement versioned payment risk rules and show the reasons behind each score.
- [x] Build deterministic 7-, 30-, and 60-day forecasts with visible assumptions and disputed amounts.
- [x] Verify calculations against fixed fixtures and review desktop and mobile layouts.
- [x] Build Risk Intelligence with a five-factor deterministic engine, dashboard, detail pages, snapshots, configurable thresholds, scheduled reassessment, and grounded explanation agent.
- [x] Build Cash Flow Intelligence with 7-, 30-, 60-, and 90-day scenarios, income and recurring expense plans, cash checkpoints, snapshots, and read-only simulations.
- [ ] Verify Cash Flow explanations against the deployment AI provider.
- [ ] Run the Risk Intelligence explanation agent against the configured deployment model.

### Phase 4 verification

- Vercel Web Interface Guidelines and the existing DesignLang export informed the design. The receivables suite covers exact balances, aging boundaries, scored risk reasons, disputed balance exclusion, and cumulative forecasts.
- The frontend production build and 14 unit and integration tests passed against disposable Windows PostgreSQL and Docker Mailpit. Chrome review at 1440 px and 390 px checked page width, keyboard focus, forecast disclosure, and invoice navigation. Playwright was used after the Agent Browser executable failed to launch on Windows.
- The workspace visual refresh adds adaptive navigation, a compact settings disclosure, animated charts, and a matching sign-in screen. Chrome review also checks reduced motion at 320 px and Escape-to-close behavior in workspace settings.
- The redesign at `432c02d` applies Geist typography and a lavender and indigo palette across the shell, dashboard, customers, invoices, reminders, and sign-in. The invoice register shows customer and dispute status, with a split view on desktop and a full-width detail view on mobile. Local production builds, type checks, and receivables tests passed. Chrome verified the seeded workspace at desktop, 390 px, and 320 px widths, including reduced motion and execution history.
- Risk Intelligence passed its PostgreSQL integration and Chromium workflow tests, including missing history, weighted scoring, threshold revisions, tenant isolation, snapshots, financial-event recalculation, and simulated UTC rollover. A separate smoke test with the scheduler enabled assessed a new customer and refreshed the assessment after invoice issuance. The PostgreSQL migration and replay, OpenAPI routes, TypeScript checks, and Next.js Webpack production build passed.
- Thirty-two local Node tests passed across Risk Intelligence and the regression suites. The NestJS explanation integration used a mocked provider and verified that explanations left the stored score intact. Python source parsed successfully. Windows Application Control blocked the Python suite at import, and live Groq and Mailpit-dependent checks were outside the local run.

## Phase 5 — AI collections and audit

- The [collections contract](architecture/collections.md) defines the MCP tools, approval and delivery transitions, and audit requirements.

- [x] Connect FastAPI and CrewAI to tenant-scoped MCP tools for receivables context and reminder drafting.
- [x] Build reminder review and human approval for the exact recipient and draft revision.
- [x] Queue approved email with idempotency and reconcile uncertain delivery outcomes.
- [x] Recheck the persisted actor's current tenant membership and role when a BullMQ job executes. Test revoked permissions and cross-tenant jobs.
- [x] Add AI execution history and audit trails for tool calls, approvals, and delivery.
- [x] Test approval invalidation, paid and disputed invoice handling, duplicate-send prevention, and delivery with the test mail adapter.
- [x] Build the AI Collection workspace with scoped MCP context, bilingual templates, approval requests, scheduled agent runs and retries, communication limits, and token usage.
- [x] Implement the [Approval Center](architecture/approval-center.md) with six request types, immutable versions, tenant-scoped audit history, two-person review of sensitive actions, and separate execution outcomes.
- [x] Implement the [Action Center](architecture/action-center.md) with event-driven task projection, deterministic priority, list and Kanban views, assignments, notifications, and seven-day shortage monitoring.
- [x] Implement [Workflow Automation](architecture/workflows.md) with a structured builder, templates, version history, synthetic previews, scheduled and event-driven execution, and approval-gated delivery.
- [ ] Run the expanded AI Collection flow against the configured live provider and deployment mail transport.
- [ ] Verify the formal overdue workflow against the deployment AI provider and Redis-backed reminder delivery.

### Phase 5 verification

- The Action Center passed migration and replay, migration consistency checks, OpenAPI checks, TypeScript checks, and the Next.js Webpack production build. Forty-three Node tests passed, including Chromium Action Center interactions, tenant and assignment permissions, concurrent projection and replay, settlement and reversal, bank classification, and cash snapshot calculations. A smoke test verified the enabled worker generated and resolved a task without any Action Center API reads.
- The two Action Center Python tests passed with a mocked recommendation provider. Windows Application Control blocked four existing Python suites when they loaded `unicodedata` through the HTTP test client. Live Groq recommendations and the integrated Redis mail pipeline remain release checks. The repository has no configured lint command.

- The Approval Center passed the local PostgreSQL migration and replay, OpenAPI checks, TypeScript checks, and the Next.js Webpack production build. The regression suite passed 39 tests, including Chromium workflows for two-person reversal, dynamic sidebar counts, reconciliation proposals, and Tamil reminder review and sandbox delivery. The scheduled worker also executed an approved collections pause automatically in a separate smoke test. Tests cover stale and revoked approvals, expiry, queued cancellation, existing reminder adoption, settlement invalidation, authorization, and concurrent replays.
- The live Groq and Redis-backed mail delivery checks remain open for release verification. Local mail tests used a sandbox adapter and a local SMTP test sink. The repository has no configured lint command.

- PostgreSQL migration and replay, workspace OpenAPI routes, TypeScript checks, and the Webpack production build passed. The Chromium collection demonstration used actual MCP endpoints, a simulated model plan, and a sandbox email adapter. It verified the sequence from overdue risk review through Tamil drafting, approval request, human approval, one authorized email, and an audit record. Coverage includes duplicate attempts, balance changes before delivery, disputed invoices, draft-job retries, and tenant-scoped tools. A separate smoke test verified that the enabled scheduler claimed a due follow-up on startup and saved one approval request with token usage.
- Thirty-four Node tests passed, including the collections, delivery, risk, reconciliation, receivables, and identity regressions. Python source parsed successfully. Windows Application Control blocked local Python test discovery, and the live Groq and Mailpit-dependent checks were outside this local run.

- The NestJS MCP endpoint and database migration are implemented. The disposable PostgreSQL integration test passed for capability expiry, role changes, tenant isolation, paid invoice rejection, and concurrent draft retries. Migrations applied twice.
- FastAPI reads receivables and saves drafts through MCP. CrewAI uses Groq for generation. The Python suite and FastAPI health check passed on [hosted CI](https://github.com/SanjaykannaR/PayFlow/actions/runs/47032901612). A direct Groq request generated reminder text with synthetic input.
- The organization API can submit collection runs and read their status. The PostgreSQL integration test passed for concurrent idempotent submissions, reconciliation after a lost drafting response, upstream failure, and tenant and role enforcement. Migrations applied twice.
- The [live Groq drafting workflow passed](https://github.com/SanjaykannaR/PayFlow/actions/runs/47034317912). A synthetic invoice submitted through NestJS produced a saved reminder through FastAPI, CrewAI, Groq, and MCP. The test verified the recipient, draft revision, and idempotent replay.
- Local approval verification passed against disposable PostgreSQL. The invoice page rendered the recipient and approval controls, and the API tests covered concurrent approval retries, stale revisions, billing email changes and reversions, ineligible invoices, tenant isolation, and role enforcement. The migration applied twice, and the frontend production build passed with Webpack after the Turbopack build stalled locally.
- Phase 5 passed [Baseline checks](https://github.com/SanjaykannaR/PayFlow/actions/runs/47038066073) and [Live Groq drafting](https://github.com/SanjaykannaR/PayFlow/actions/runs/47038066077) at `c9f678c`. Baseline verified one approved email reached Mailpit through Redis and BullMQ, along with concurrent duplicate submissions, cross-tenant jobs, role revocation, paid and disputed invoices, invalidated approvals, and recovery from ambiguous or interrupted delivery. The live test generated and saved a synthetic reminder through Groq.

## Phase 6 — Release verification and contest demo

- The hosted release demo uses a fresh stack on GitHub Actions with a seeded synthetic dataset. A persistent staging deployment remains open until a hosting target is selected.

- [ ] Select a staging host, deploy PayFlow, seed synthetic demo data, and verify the demo and test inbox against the staging URL.
- [ ] Verify baseline checks and the live release demo for the expanded workspace checkpoint `aba8292` or its successor.
- [x] Document local setup, migrations, seeding, test commands, and recovery.
- [x] Run the existing Node.js, Python, and Playwright suites against the hosted test stack.
- [ ] Add and run the Jest and Vitest suites specified in the original test plan.
- [x] Verify invoice issuance, partial payment, updated analytics, and approved reminder delivery in the demo.
- [x] Record the hosted release verification results and current limitations.

### Phase 6 verification

- [Baseline checks](https://github.com/SanjaykannaR/PayFlow/actions/runs/47040400638) and the [release demo](https://github.com/SanjaykannaR/PayFlow/actions/runs/47040400278) passed at `0f4f171`. The hosted stack replayed the synthetic seed, verified the outstanding balance moved from 30,003 to 20,003 paise after partial payment, and used Chromium to review and send an approved reminder. Mailpit verified one matching email. The first release run reached Mailpit and exposed normal SMTP CRLF conversion; the test now normalizes line endings before comparing message text.
- The repository runs backend tests with Node's test runner, Python tests with `unittest`, and the browser demo with Playwright. Jest and Vitest suites are still absent. Hosted verification is disposable and uses Mailpit. Persistent staging and staging mail configuration remain open.
- The local browser preview was refreshed with two synthetic organizations, 10 customers, 18 invoices, and four sample reminder drafts. The preview contains overdue, partially paid, paid, and disputed invoices. The hosted seed remains the reproducible setup for a fresh test instance.
- The latest [baseline run](https://github.com/SanjaykannaR/PayFlow/actions/runs/47047282179) and [live release run](https://github.com/SanjaykannaR/PayFlow/actions/runs/47047281659) passed at `68ca25e`. The live run verified the redesigned workspace against Groq and Mailpit. Updating both workflows to `pnpm/action-setup@v5` cleared the Node.js 20 warning.

### Reports release verification

- [x] Verify twelve reports, tenant permissions, ledger reconciliation, reversal handling and partial disputes locally.
- [x] Verify report pagination, internal scheduling concurrency and role revocation.
- [x] Inspect mobile and desktop reports and PDF export pages.
- [ ] Run the updated reporting and workspace CI job in the hosted release stack for `fdbb902`.
- [ ] Verify representative production volumes and tune export limits from measured latency.

### Contest audit and Settings checkpoint

- [x] Review all 16 requested workspaces for routes, backend connectivity, financial workflows, tenant permissions, and user-facing states.
- [x] Run TypeScript build and typecheck, migration/replay checks, and the configured backend integration and browser suites locally against an isolated audit database.
- [x] Add synthetic role accounts and a guarded repeatable demo reset script.
- [x] Document the architecture, AI boundaries, API/data map, deployment blockers, contest demo, and audit findings.
- [x] Build and verify the organization Settings workspace with a passing local Settings API integration test.
- [ ] Run hosted CI for `fdbb902` and complete Python 3.12 test verification.
- [ ] Select and verify a production-like staging deployment, including backups, monitoring, email, and recovery.

### Browser QA fixes and demo verification

- [x] Add the PayFlow favicon and redirect authenticated visitors away from sign-in. Preserve invitation links and keep sign-in available to users with stale sessions. Three identity integration tests passed.
- [x] Add a keyboard-accessible show/hide password button to sign-in and account creation. Verified at desktop and mobile widths in Chromium.
- [x] Replace the hardcoded Overview net cash placeholder with a link to the 90-day Cash Flow forecast. Clarify that the seven-day Action Center plan is separate. Verified the link on mobile Chromium with a synthetic organization selected.
- [x] Add bank CSV guidance and a downloadable sample to Reconciliation. Chromium downloaded the sample and previewed two valid rows without importing transactions.
- [x] Align the Reports daily generation checkbox and prevent horizontal overflow when the saved-report settings are expanded. Verified at 1440 px and 375 px.
- [x] Separate Collection Policies, AI Configuration, and Invoice Settings saves. Verify that concurrent edits to different preferences are retained, approval cannot be disabled, and unauthorized edits are rejected. The Settings integration test and desktop/mobile Chromium checks passed.
- [x] Restore the local AI demo on port 8000 with Python 3.12, matching internal service credentials, and an MCP URL that reaches the demo API. These are local runtime settings. All 14 Python tests passed in the container.
- [x] Verify live AI Financial Insights and Action Center recommendations with synthetic data. Both browser actions returned HTTP 200. Verify that the overdue invoice creates a draft and the disputed invoice requests human review without creating a reminder. No email was sent.
- [x] Run the production build, typecheck, and whitespace check for the follow-up changes.
- [x] Verify `b73b69e` in hosted CI before merging and confirm the subsequent run on `main`. [Baseline checks #30 on the feature branch](https://github.com/SanjaykannaR/PayFlow/actions/runs/49987022378) and [Baseline checks #31 on `main`](https://github.com/SanjaykannaR/PayFlow/actions/runs/49987438989) both passed.
- [ ] Investigate Chromium warnings for preloaded CSS. Customer Documents and the informational Settings sections remain outside this fix set.

### Hosted contest demo verification

- [x] Deploy the synthetic contest demo on Render Free with Neon Free and Groq Free. The public frontend, NestJS API health endpoint, and Python AI health endpoint each returned HTTP 200. [Live sign-in](https://payflow-contest-web.onrender.com/sign-in) · [API health](https://payflow-contest-api.onrender.com/api/v1/health) · [AI health](https://payflow-contest-ai.onrender.com/health)
- [x] Verify that the seeded read-only viewer and owner can sign in through the hosted frontend and reach the workspace. Share viewer credentials privately.
- [x] Generate a live Groq reminder draft for `DEMO-OVERDUE` in the synthetic Kaveri organization. The request returned HTTP 202 after 41 seconds, the run completed, and the saved draft was linked to a human approval request. No email was sent.
- [x] Fix the frontend proxy timeout exposed by the first hosted drafting attempt. The production build and a 32-second local proxy test passed, and the hosted retest passed after the frontend redeployed. [Deployed frontend commit](https://github.com/SanjaykannaR/PayFlow/commit/78f23daa34b0f920ac63c9f6a9fbffa771f1d2a6) · [Baseline checks #36](https://github.com/SanjaykannaR/PayFlow/actions/runs/50297037031)
- The hosted demo uses synthetic data and keeps external email delivery and background schedules disabled. See the [free deployment runbook](runbooks/free-contest-deployment.md) for cold starts and the local mail sandbox.

### Hosted viewer QA follow-up

- [x] Apply frontend security headers for clickjacking, content sniffing, referrers, and browser permissions. Enable HSTS with the hosted HTTPS API configuration and remove the Next.js framework header.
- [x] Hide organization creation and verification email actions when the hosted demo disables them. Pass the identity-email flag to the Render frontend so the workspace menu follows the same configuration as the API.
- [x] Wrap customer detail tabs and payment columns on desktop, align dispute eligibility checkboxes, and mark the invoice register icon as decorative.
- [x] Label Overview CSV amounts in paise and distinguish invoice-based risk flags from saved portfolio assessments.
- [x] Run the production build and typecheck. Verify headers, viewer controls, copy, and desktop and mobile layouts in Chromium against the synthetic demo data.
- [x] List invoice attachments in Customer Documents and reuse the authorized invoice download route. Cover metadata, download integrity, and tenant isolation in the customer integration suite.
- [x] Reduce workspace data round trips by fetching session and organization list together and using the validated team role directly. Disable speculative prefetches in the workspace and customer tabs and use consistent stylesheet links across initial loads and client navigation.
- [x] Enforce a per-response script nonce on rendered pages and disable shared caching for those responses.
- [x] Verify the hosted Documents empty state, detail navigation, and distinct script nonces across responses. The customer integration test covers the populated list and byte-for-byte download.
- [x] Separate the shared request form from Approval Center styles to avoid preloading that stylesheet on customer detail pages.

### Final live QA for `e13ddac`

- [x] Render marked frontend revision `e13ddac` live. Playwright signed in as the synthetic viewer and navigated through Overview, the customer directory, and the customer detail page. [Live PayFlow AI on Render](https://payflow-contest-web.onrender.com/sign-in)
- [x] Customer Documents returned an empty list for the demo customer and displayed the empty state. CI verified a populated list, a byte-for-byte attachment download, and tenant isolation.
- [x] The first sampled customer detail response started in 1.38 seconds, compared with 1.94 seconds before the fixes. This smoke test sampled one customer route.
- [x] Chromium recorded zero unused CSS preload warnings and zero CSP violations in the tested flow. Separate page responses returned distinct script nonces and included `Cache-Control: private, no-store`.
- [x] GitHub Actions passed for `e13ddac` before and after merging. [Deployment branch CI #47](https://github.com/SanjaykannaR/PayFlow/actions/runs/50445999801) · [Main CI #48](https://github.com/SanjaykannaR/PayFlow/actions/runs/50446279199)

### Google sign-in button release for `6f32802`

- [x] Redesign **Continue with Google** as a full-width button aligned with password sign-in. Add the official Google mark, an “or” divider, visible keyboard focus, and a pending state during OAuth handoff.
- [x] Verify the live sign-in page at 1440 px and 375 px. Chromium confirmed the logo loaded, the buttons aligned, keyboard focus was visible, and the page had no horizontal overflow. [Live PayFlow sign-in](https://payflow-contest-web.onrender.com/sign-in)
- [x] Complete a fresh Google sign-in with a linked Viewer account and verify that it opens Receivables Overview in the synthetic workspace. The public signup control remained hidden. [Live workspace](https://payflow-contest-web.onrender.com/workspace)
- [x] Verify GitHub Actions on the deployment branch and `main`, and confirm Render activated frontend revision `6f32802`. [Deployment branch CI #53](https://github.com/SanjaykannaR/PayFlow/actions/runs/50585781715) · [Main CI #54](https://github.com/SanjaykannaR/PayFlow/actions/runs/50586088528) · [Render frontend deploy](https://dashboard.render.com/web/srv-dcht6r1ksfps73ades00/deploys/dep-dcjmf1qfngtc73ebu60g)

### Final contest submission

- [x] Save the [paste-ready contest submission](contest/submission.md) with the live demo, repository link, five-minute walkthrough, and Codex contribution disclosure.
- [x] Verify that commit `3a3477b` passed CI on `main`. [GitHub Actions Baseline checks #58](https://github.com/SanjaykannaR/PayFlow/actions/runs/50587463098)
- [x] Verify that checklist commit `f861977` passed CI on `main`. [GitHub Actions Baseline checks #60](https://github.com/SanjaykannaR/PayFlow/actions/runs/50588096514)

### Administration sidebar follow-up for `2ab41f5`

- [x] Hide navigation sections when the signed-in role has no visible links. The Viewer no longer sees an empty **Administration** heading.
- [x] Verify the Viewer sidebar on the live desktop and mobile layouts. Verify that the live Owner sidebar shows **Team Management**, **Audit Logs**, and **Settings**.
- [x] Confirm CI passed and Render activated frontend revision `2ab41f5`. [Deployment branch CI #63](https://github.com/SanjaykannaR/PayFlow/actions/runs/51507840374) · [Main CI #64](https://github.com/SanjaykannaR/PayFlow/actions/runs/51508257263) · [Render frontend deploy](https://dashboard.render.com/web/srv-dcht6r1ksfps73ades00/deploys/dep-dcm9riu8bjmc73fhmo6g)
- [x] Add the [full demo video](../payflow-full-demo.mp4) to the repository.
- [x] Verify that commit `6b8ff4e` passed CI on `main`. [GitHub Actions Baseline checks #66](https://github.com/SanjaykannaR/PayFlow/actions/runs/51509645736)

### Sidebar spacing and Administration for `71c6289`

- [x] Keep consistent spacing between sidebar groups when role-based filtering hides Administration. Place **Settings** alongside **Team Management** and **Audit Logs** within **Administration**.
- [x] Verify on the live site that the Viewer has consistent sidebar spacing and no Administration links. Verify that the Owner sees all three Administration links, including Settings within the group.
- [x] Verify deployment-branch CI passed and Render activated frontend commit `71c6289`. [Deployment branch CI #69](https://github.com/SanjaykannaR/PayFlow/actions/runs/51510958537) · [Main CI #70](https://github.com/SanjaykannaR/PayFlow/actions/runs/51511455616) · [Render frontend deployment](https://dashboard.render.com/web/srv-dcht6r1ksfps73ades00/deploys/dep-dcma5vv40ujc73a860r0)
- [x] Sign in as the live demo Owner and select **Demo Sahyadri Precision Works**. Confirm **Team Management**, **Audit Logs**, and **Settings** appear under **Administration** and each page returns HTTP 200. [Live workspace](https://payflow-contest-web.onrender.com/workspace)
- [x] Verify that checklist commit `9eb0743` passed CI on `main`. [GitHub Actions Baseline checks #72](https://github.com/SanjaykannaR/PayFlow/actions/runs/51512364821)
- [x] Verify that Owner-checklist commit `788c87a` passed CI on `main`. [GitHub Actions Baseline checks #74](https://github.com/SanjaykannaR/PayFlow/actions/runs/51513952274)
- [x] Investigate the CI failure on `main` for `3a34111`. The approval integration test expected `executed` while the asynchronous delivery still left the approval in `executing`. [Failed GitHub Actions run](https://github.com/SanjaykannaR/PayFlow/actions/runs/51514948366)
- [x] Fix the approval test in `14a96d0` by polling for completion within a bounded window and requiring `executed` as the final status. [Passing CI on main](https://github.com/SanjaykannaR/PayFlow/actions/runs/51516008346)
- [x] Verify that approval CI documentation commit `5d55c9f` passed CI on `main`. [GitHub Actions Baseline checks #80](https://github.com/SanjaykannaR/PayFlow/actions/runs/51517146777)
