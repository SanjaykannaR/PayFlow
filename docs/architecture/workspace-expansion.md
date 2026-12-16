# Workspace expansion

## Phase 1 API contracts

Both endpoints use a Better Auth session cookie and an organization UUID. Invalid UUIDs return 400, missing sessions return 401, and insufficient access or nonmembership returns 403. Responses contain whole-number record counts. These are read-only requests with no pagination, currency fields, or idempotency keys.

| Endpoint | Access | Response |
| --- | --- | --- |
| `GET /api/v1/orgs/{orgId}/analytics/overdue-count` | Organization member | `{ "count": 0 }`. Counts issued invoices with a positive balance and a due date before the current UTC date, including disputed invoices. |
| `GET /api/v1/orgs/{orgId}/reminder-drafts/pending-count` | Organization owner or admin | `{ "count": 0 }`. Counts draft revisions that can be approved. The recipient must still match the billing email, the current revision must have no approval record, and the issued invoice must have a positive balance with no active dispute. |
| `GET /api/v1/orgs/{orgId}/approval-requests/pending-count` | Organization owner or admin | `{ "count": 0 }`. Counts pending Approval Center requests and eligible existing reminder drafts. |
| `GET /api/v1/orgs/{orgId}/action-center/open-count` | Organization member | `{ "count": 0 }`. Counts visible open and in-progress tasks. |

The Action Center badge shows open and in-progress tasks the viewer can access. The Approvals badge shows the centralized pending approval count. Badges are hidden for zero, when there is no selected organization, and when a count is unavailable. Counts refresh after workflow decisions and organization switches. The visible sidebar checks both counts every 30 seconds.

The new routes require an authenticated user with a selected organization membership. Role and capability checks are enforced by the owning backend service. The frontend permission matrix controls visibility and affordances, while organization scoping remains authoritative on the server.

## Implementation checklist

| Phase | Status | Scope and backend dependencies |
| --- | --- | --- |
| 1. Navigation foundation | Implemented | Grouped navigation, protected module routes, responsive drawer, compact controls, and live counters. Dedicated pages indicate where features are still under development. |
| 2. Receivables expansion | Implemented | Customer 360, enterprise Invoices, Payments, and Bank Reconciliation are available. |
| 3. AI and automation | Implemented | Risk Intelligence, AI Collection, Workflow Automation, the Approval Center, and the Action Center are available. |
| 4. Financial intelligence | Implemented | Cash Flow Intelligence, Disputes, and the Reports workspace are available. |
| 5. Administration | Implemented | Team Management and Audit Logs use organization roles and backend authorization. Settings remains a separate workspace item. |
| 6. Quality assurance | Partially implemented | Organization and module integration suites, opt-in Playwright workflows, migration replay, workspace type checks and production builds run in CI and were exercised locally against an isolated database during the contest audit. | Python tests were not run on the audit machine, no standalone E2E directory or configured lint/type-test stack exists, and production-volume/performance/deployment checks remain open. |

### Module checklist

Completed covers the current scope. Partially implemented means some requested functionality is available through a dedicated page, an existing workflow, or an API. Pending means the dedicated workflow is still open.

| Module | Status | Available now | Remaining work |
| --- | --- | --- | --- |
| Overview | Completed | Date-filtered KPI comparisons, aging and inflow forecasts, trends, customer risk, priority queues, collection activity, transaction history, drill-downs, CSV export, and optional audited AI insights. | Net cash projections are available in the dedicated Cash Flow workspace. |
| Action Center | Completed | Nine task conditions, list and Kanban views, deterministic priorities, scoped assignments, status actions, notifications, audit history, read-only AI recommendations, and seven-day shortage alerts. | Verify live AI recommendations in the release environment. |
| Customers | Completed | Customer 360 profiles, searchable and sortable directory, CSV import/export, contacts, internal notes, promises, archival, and integrated receivables and collection history. | Documents requires tenant-scoped file storage and authorization. |
| Invoices | Completed | Searchable invoice directory, independent statuses, exact GST and discounts, numbered drafts, PDF and source attachments, CSV import, reviewed AI extraction, recurring drafts, credit notes, write-offs, and invoice-linked payment and communication history. | Verify extraction against a configured provider in the deployment environment. |
| Payments | Completed | Dashboard, searchable register, manual payments by method, multi-invoice allocations, available credit, PDF receipts, private evidence, CSV export, and audited reversals. Invoice settlement invalidates prior reminder drafts and approvals. | Automated processor ingestion belongs to a separate integration. |
| Reconciliation | Completed | Mapped CSV import and preview, duplicate tracking, explainable suggestions, manual and split matches, existing-payment links, exclusions, notes, and audited unmatching. | Live bank feeds are outside the CSV workflow. |
| AI Collection | Completed | Collection priority queue, English and Tamil drafts, approval requests, scheduled follow-ups, communications, payment promises, delivery metrics, and agent activity with token usage. | Confirm live provider and mail delivery in the deployment environment. |
| Risk Intelligence | Completed | Versioned customer and invoice assessments, explicit missing history, distribution and trend charts, saved factor breakdowns, configurable thresholds, scheduled recalculation, and a read-only explanation agent. | Numeric scores use heuristic collection-priority rules. |
| Workflows | Completed | Tenant-scoped dashboard, ordered rule builder, reusable templates, immutable versions, synthetic dry runs, scheduled and event-driven triggers, cancellation, execution history, and human-approved reminder delivery. | Verify the configured AI provider and Redis-backed email delivery in the release environment. |
| Approvals | Completed | Central dashboard and sidebar count, versioned review, six action types, assignments, expiry, approval history, idempotent execution, and two-person approval for sensitive actions. | Add new action types as Workflows and Disputes expand. |
| Cash Flow | Completed | Confirmed cash with posted adjustments, planned income and recurring expenses, 7/30/60/90-day three-scenario forecasts, shortage alerts, what-if simulation, snapshots, and advisory AI explanations. | Verify explanations against the deployment AI provider. |
| Disputes | Completed | Case register, partial disputes, assignments, evidence attachments, notes, communications, approved manual drafts, settlement records, AI briefs, and official MSME escalation links. | Verify the dispute assistant with the deployment AI provider. |
| Reports | Completed | Twelve reports using organization records, closing and period metrics, previous-period comparisons, customer/status/risk filters, record links, pagination, CSV/PDF exports, print layouts, saved configurations and daily internal generation. | Historical cash forecasts require saved snapshots. Export limit is 10,000 rows. |
| Team Management | Completed | Six organization roles, centralized capability matrix, member dashboard, invitations, role assignment, suspension and reactivation, revocation, safe last-owner handling, organization switching, tenant checks and audit entries. | Native organization-setting endpoints remain governed by the existing Better Auth plugin. |
| Audit Logs | Completed | Central redacted event service, append-only records with configured retention, tenant and role-scoped activity dashboard, actor/category/status/resource/date filters, event details, financial-change feed, CSV export, and authentication, Team, financial, AI, approval, workflow, reconciliation and dispute activity. | Failed transactions that roll back cannot persist their failure event in the same transaction. Add a separate failure writer for any operation whose failure must be durably recorded. |
| Settings | Partially implemented | Tenant-scoped organization profile, invoice payment terms, collection language, AI collection enable control, existing risk thresholds, integration status and SMTP/AI connectivity tests, audit entries. | Personal profile/authentication management, notification delivery preferences, provider credentials/model/token configuration, gateway/storage integrations, automated backup controls and data-deletion workflows. Unsupported integrations are marked unavailable. |

### Phase 1 verification

The Next.js production build was verified with Webpack. Type checks passed for the frontend, backend, and database packages. Seventeen Node.js tests and three Python tests passed. The opt-in live Groq release test was skipped. Chrome verified the sidebar at widths of 1440, 820, 390, and 320 pixels, including compact keyboard tooltips, drawer focus and dismissal, pinned Settings, and active-route highlighting. The HTTP tests verified guest redirects, unknown-route responses, role restrictions, and tenant-scoped counts. The repository has no configured lint command.

### Approval Center verification

The production build, database migration and replay, and 39 Node tests passed. Chromium verified the reviewer flow at mobile and desktop widths, refreshed the pending badge after a decision in a second session, and followed approval links from Payments, Reconciliation, and AI Collection. The release checklist records delivery checks that still require the integrated release environment.

### Action Center verification

The production build, migration and replay, 43 Node tests, and both Action Center Python tests passed. Chromium verified filtering, Kanban navigation, assignment, notifications, task completion, and shortage monitoring at mobile and desktop widths. The enabled refresh worker generated and resolved a synthetic overdue task without an Action Center API read. The release checklist records live-provider verification and the Python environment limitation.

### Workflow Automation verification

PostgreSQL applied and replayed migration `0020_workflows.sql`. Drizzle found no schema drift. TypeScript checks, the Webpack production build, the workflow OpenAPI routes, and 48 Node tests passed. Chromium verified template preview, activation, history, and versions at mobile and desktop widths. The enabled worker completed an invoice-triggered run and a daily run without API polling. An integration test exercised the scoped MCP tools and verified one sandbox delivery after the selected finance manager approved the exact reminder.

Live model generation and Redis-backed delivery remain release checks. The local run excluded the Mailpit invitation test and skipped the opt-in live Groq demo. Windows Application Control blocked the Python test imports. Python syntax checks passed, and the new Python test is part of the CI suite. The repository has no configured lint command.

### Cash Flow Intelligence verification

PostgreSQL applied and replayed migration `0021_cash_flow.sql` and upgraded an existing database at `0020_workflows.sql`. Drizzle found no schema drift. TypeScript checks, the Webpack production build, and all 11 Cash Flow OpenAPI paths passed. Fifty-four Node tests passed, including Chromium's mobile and desktop expense, payment status, simulator, and snapshot workflow. The integration tests verified paise arithmetic, receipt and reversal reconciliation, dispute exclusions, promise allocation, tenant access, and snapshot replay.

Both Cash Flow Python tests passed, including the authenticated AI endpoint with a mocked model response. The broader local Python suite could not import existing MCP-dependent tests in the Windows environment. Live model generation and the Mailpit invitation test remain unverified in this run.

### Payment Dispute Management verification

On 9 December 2026, a fresh PostgreSQL instance applied migrations through `0022_dispute_management.sql`. All six Disputes tests passed, including Chromium at 390 and 1440 pixels. Integration tests covered protected uploads, assignment and tenant permissions, reminder holds, partial exposure in forecasts and risk, negotiated settlements, and a concurrent evidence upload during AI generation. All three TypeScript packages passed type checking and builds, and all 14 Python tests passed. Live dispute model verification remains open.

This checklist covers the workspace expansion. The original release checklist is in [Implementation checklist](../todos.md).

### Reports verification

On 15 December 2026, reporting integration and input checks passed across all twelve report kinds. Chromium verified the workspace at 390 and 1440 pixels. Fixed paise fixtures reconcile with Overview and Cash Flow, including reversals, partial disputes and pagination. Concurrent internal generation persisted one result and role revocation disabled scheduling. CSV and two-page A4 PDF exports passed API checks and visual inspection. Type checks and production builds passed. Existing receivables, cash flow and dispute suites passed 26 tests with five opt-in browser/live tests skipped. The two report tests passed with reports browser checks enabled. The repository has no configured lint command. Hosted CI is configured for reports and was not run in this implementation session.
