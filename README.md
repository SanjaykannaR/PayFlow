# PayFlow AI

**Autonomous Receivables and Financial Intelligence Platform**

PayFlow AI is a multi-tenant B2B SaaS project for the **GeeksforGeeks × Codex contest**. It is designed for Indian micro, small, and medium enterprises (MSMEs) that need to track what customers owe, decide which invoices need follow-up, and estimate when payments will arrive.

**Project status** The contest prototype has dedicated workspaces for Overview, Customers, Invoices, Payments, Reconciliation, Risk Intelligence, AI Collection, Approvals, Action Center, Workflows, Cash Flow, Disputes, Reports, Team Management, Audit Logs, and Settings. Settings has a documented partial scope. See the [submission readiness report](docs/contest/readiness-report.md) and [workspace checklist](docs/architecture/workspace-expansion.md) for verified coverage and remaining work. Production readiness has not been established.

## What PayFlow AI is designed to do

| Capability | What finance teams can do |
| --- | --- |
| Organizations and roles | Manage separate organizations, invite teammates, and control access by role. |
| Customers and invoices | Manage billing contacts, issue INR invoices with GST and discounts, generate PDFs, import drafts from CSV, review AI extraction from PDFs and images, configure recurring drafts, and track credits and outstanding balances. |
| Payments and disputes | Record payments by method and reference, allocate across invoices, manage customer credits, download receipts, attach evidence, reverse payments with an audit trail, and track invoice disputes through resolution. |
| Bank reconciliation | Preview and import bank CSV files, review explainable match suggestions, and confirm, split, or unmatch credits through an auditable review workflow. |
| Receivables dashboard | See overdue balances, aging buckets, and invoices that need follow-up. |
| Payment risk | Review versioned customer and invoice scores, explicit insufficient-history assessments, factor contributions, risk trends, and AI-assisted collection recommendations. |
| Cash flow forecasting | Estimate receivables inflows over 7, 30, and 60 days using due dates and historical payment delays. |
| AI-assisted collections | Prioritize overdue invoices, schedule draft-only follow-ups, review personalized English or Tamil reminders, approve exact revisions, and track delivery and agent activity. |
| Audit trail | Review financial changes, AI tool calls, approval decisions, and delivery outcomes. |

The first release focuses on INR invoices, manual payment recording, and email reminders. The forecast estimates incoming invoice payments and shows how disputed balances are treated.

## Planned demo workflow

[Watch the full PayFlow AI demo (MP4)](payflow-full-demo.mp4).

1. A finance user issues an invoice, then records a partial payment.
2. The invoice detail and dashboard reflect the remaining balance. The user can see the factors behind the customer's risk score and how outstanding invoices contribute to projected receipts.
3. The collection agent uses authorized invoice and customer context to draft a reminder.
4. An authorized reviewer checks the recipient and exact message, then approves the draft. Changes to the approved draft require fresh approval.
5. A background worker checks approval and invoice eligibility before sending through a test email adapter. The audit history records the draft, approval, and delivery outcome.

## Architecture and stack

| Layer | Technology and responsibility |
| --- | --- |
| Frontend | Next.js, TypeScript, Tailwind CSS, accessible React components, custom charts, and server-rendered organization workspaces. |
| API | NestJS modular monolith with Better Auth for sessions and organization-level role-based access control. The API owns business rules and exposes versioned, organization-scoped endpoints. |
| Database | PostgreSQL and Drizzle ORM for memberships, customers, invoices, payment allocations, disputes, reminders, and audit events. |
| Worker | PostgreSQL persists workflow executions and scheduled drafts. Redis and BullMQ coordinate approved email delivery and its retries. |
| AI service | Python, FastAPI, CrewAI, MCP, and the configured Groq OpenAI-compatible API. The service accesses narrowly scoped tools and returns proposals to the backend. |
| Infrastructure and tests | Docker for local services, GitHub Actions for CI, Node.js `node:test`, Python `unittest`, and opt-in Playwright browser tests. |

The API and worker run as separate processes from the same NestJS codebase. A separately deployed Python service handles AI drafting. The monorepo uses pnpm workspaces for TypeScript and uv for Python.

## Security and financial correctness

- **Tenant isolation.** Check authenticated organization membership and role permissions at API, database access, worker, and MCP boundaries. Use tenant-scoped foreign keys for organization-owned records.
- **Payment accuracy.** Store INR as integer paise. Apply payment allocations transactionally and use idempotency keys to prevent duplicate submissions.
- **Human approval.** Give the agent read-only access to authorized business context. The backend validates the approved recipient and draft revision before dispatch and checks whether a payment or dispute has changed eligibility.
- **Reliable retries.** Persist queued work and deduplicate operations. Reconcile uncertain email delivery outcomes before retrying.
- **Traceability.** Record financial changes, AI runs, tool calls, approvals, and job outcomes. Keep credentials in environment variables and use synthetic data for tests and demos.

## Repository layout

The directory scaffold reserves these locations for implementation. GitHub displays directories once they contain tracked files.

| Path | Purpose |
| --- | --- |
| `apps/frontend` | Next.js pages, features, and shared UI components |
| `apps/backend` | NestJS API modules, BullMQ workers, and backend tests |
| `services/ai` | FastAPI service, CrewAI workflows, MCP integration, and Python tests |
| `packages/db` | Drizzle schema, migrations, and synthetic seed data |
| `packages/api-client` | TypeScript client generated from the OpenAPI contract |
| `compose.yaml` | Local PostgreSQL, Redis, and Mailpit services |
| `.github/workflows` | CI and deployment workflows |
| `tests/e2e` | Reserved directory. Opt-in Playwright tests currently live in backend test files. |
| `docs` | Project checklist, architecture decisions, and runbooks |

## Local development

See the [local development runbook](docs/runbooks/local-development.md) for Docker dependencies, migrations, build commands, and service URLs.

See the [invoice API contract](docs/architecture/receivables.md#enterprise-invoice-contract) for lifecycle transitions, paise calculations, invoice import, and adjustments.

See the [Payments API contract](docs/architecture/payments.md) for credit allocation, reversal, evidence, and reporting behavior.

See the [Reconciliation API contract](docs/architecture/reconciliation.md) for statement mapping, confidence scoring, and ledger effects.

See the [Risk Intelligence contract](docs/architecture/risk-intelligence.md) for scoring weights, threshold revisions, automatic reassessment, and the AI explanation boundary.

See the [AI Collection workspace contract](docs/architecture/collection-workspace.md) for agent capabilities, follow-up scheduling, and review and delivery safeguards.

See the [Approval Center contract](docs/architecture/approval-center.md) for reviewer permissions, action versions, execution and delivery states, and supported actions. Apply migration `0018_approval_center.sql` before starting the updated API.

See the [Action Center contract](docs/architecture/action-center.md) for task signals, priority rules, assignment permissions, notifications, and seven-day cash planning. Apply migrations through `0019_action_center.sql` to enable task projection.

Workflow Automation is available to organization owners and admins under **Workflows**. Apply `0020_workflows.sql` with `pnpm db:migrate`, then start the backend. Pick a template or build a rule, run a synthetic preview, save it, and activate it. Delivery uses the existing Approval Center and reminder queue. The workflow scheduler is enabled by default. See the [workflow contract](docs/architecture/workflows.md) for trigger timing, cancellation, and the API.

Cash Flow Intelligence is available under **Financial Intelligence → Cash Flow** after applying migration `0021_cash_flow.sql` with `pnpm db:migrate`. Confirm available cash, record planned expenses and other income, and compare the 7-, 30-, 60-, and 90-day scenarios. The simulator keeps changes separate from the live plan. AI explanations use the existing `OVERVIEW_INSIGHTS_SECRET` and configured AI service. [Cash Flow contract](docs/architecture/cash-flow.md)

Payment Dispute Management is available under **Financial Intelligence → Disputes** after applying migration `0022_dispute_management.sql`. Open a full or partial dispute, assign an analyst, upload case evidence, and record authorized resolutions. The case workspace includes an approval flow for manual correspondence and links to official MSME eligibility and escalation guidance. [Dispute contract](docs/architecture/disputes.md)

## Roadmap

1. **Foundations** — workspace setup, initial schema and API contracts, Docker, and CI.
2. **Identity and tenancy** — authentication, memberships, role permissions, and cross-tenant tests.
3. **Receivables and disputes** — customers, invoices, partial payments, dispute tracking, and synthetic seed data.
4. **Financial intelligence** — dashboard, aging views, explainable risk scores, and deterministic forecasts.
5. **AI collections and audit** — MCP tools, draft review, approval, delivery, and audit history.
6. **Release verification** — staging, setup documentation, automated checks, and contest demo.

Track progress in the [implementation checklist](docs/todos.md). See [AGENTS.md](AGENTS.md) for the engineering requirements and milestone workflow.
The [workspace module checklist](docs/architecture/workspace-expansion.md#module-checklist) records what works today and what remains for each module.
The [Overview dashboard contract](docs/architecture/financial-intelligence.md#overview-dashboard-contract) defines KPI calculations, drill-downs, CSV export, and financial insights.
The [Customer 360 contract](docs/architecture/customers.md#customer-360) covers customer lifecycle, CSV exchange, contacts, promises, and profile metrics.

For the full component, tenant boundary, database relationship, and route map, see the [system architecture map](docs/architecture/system-map.md). The [AI agent assessment](docs/architecture/ai-agent-architecture.md) lists applied and deferred controls. The [deployment readiness guide](docs/runbooks/deployment-readiness.md) describes what CI verifies and what remains for deployment.

Reports and analytics are available at /workspace/reports. See [the reporting contract](docs/architecture/reports-contract.md) for formulas, filters, saved configurations, daily internal generation and test commands. Run pnpm db:migrate to apply reporting indexes. Set PAYFLOW_REPORT_WORKER=0 to disable the internal daily report poller.

Team Management is available at /workspace/team-management. Organization activity and audit export are available at /workspace/audit-logs. See [the Team Management contract](docs/architecture/team-management.md) and [the audit log contract](docs/architecture/audit-logs.md) for permissions, event fields, redaction, retention, API filters and verification. Audit retention defaults to 2,555 days and can be disabled with PAYFLOW_AUDIT_RETENTION_DAYS=0 or configured from 30 to 36,500 days.

Settings is available at `/workspace/settings`; its active controls and unavailable sections are described in the [Settings contract](docs/architecture/settings.md). To reset the isolated synthetic contest demo, follow the [five-minute demo guide](docs/contest/demo-script.md). The reset script requires an explicit confirmation value and targets a separate Compose project.
