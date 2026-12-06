# Workspace expansion

## Phase 1 API contracts

Both endpoints use a Better Auth session cookie and an organization UUID. Invalid UUIDs return 400, missing sessions return 401, and insufficient access or nonmembership returns 403. Responses contain whole-number record counts. These are read-only requests with no pagination, currency fields, or idempotency keys.

| Endpoint | Access | Response |
| --- | --- | --- |
| `GET /api/v1/orgs/{orgId}/analytics/overdue-count` | Organization member | `{ "count": 0 }`. Counts issued invoices with a positive balance and a due date before the current UTC date, including disputed invoices. |
| `GET /api/v1/orgs/{orgId}/reminder-drafts/pending-count` | Organization owner or admin | `{ "count": 0 }`. Counts draft revisions that can be approved. The recipient must still match the billing email, the current revision must have no approval record, and the issued invoice must have a positive balance with no open or in-review dispute. |
| `GET /api/v1/orgs/{orgId}/approval-requests/pending-count` | Organization owner or admin | `{ "count": 0 }`. Counts pending Approval Center requests and eligible existing reminder drafts. |
| `GET /api/v1/orgs/{orgId}/action-center/open-count` | Organization member | `{ "count": 0 }`. Counts visible open and in-progress tasks. |

The Action Center badge shows open and in-progress tasks the viewer can access. The Approvals badge shows the centralized pending approval count. Badges are hidden for zero, when there is no selected organization, and when a count is unavailable. Counts refresh after workflow decisions and organization switches. The visible sidebar checks both counts every 30 seconds.

The new routes require an authenticated user with a selected organization membership. AI Collection, Workflows, Approvals, Team Management, Audit Logs, and Settings also require an owner or admin role. The approval count API enforces the same permissions independently.

## Implementation checklist

| Phase | Status | Scope and backend dependencies |
| --- | --- | --- |
| 1. Navigation foundation | Implemented | Grouped navigation, protected module routes, responsive drawer, compact controls, and live counters. Dedicated pages indicate where features are still under development. |
| 2. Receivables expansion | Implemented | Customer 360, enterprise Invoices, Payments, and Bank Reconciliation are available. |
| 3. AI and automation | Partially implemented | Risk Intelligence, AI Collection, the Approval Center, and the Action Center are available. Configurable Workflows remains open. |
| 4. Financial intelligence | Pending | Build dedicated Cash Flow, Disputes, and Reports workspaces. |
| 5. Administration | Pending | Build Team Management, Audit Logs, and organization Settings. |
| 6. Quality assurance | Pending | Extend integration, tenant isolation, responsive, and performance coverage as each module ships. |

### Module checklist

Completed covers the current scope. Partially implemented means some requested functionality is available through a dedicated page, an existing workflow, or an API. Pending means the dedicated workflow is still open.

| Module | Status | Available now | Remaining work |
| --- | --- | --- | --- |
| Overview | Completed | Date-filtered KPI comparisons, aging and inflow forecasts, trends, customer risk, priority queues, collection activity, transaction history, drill-downs, CSV export, and optional audited AI insights. | Net cash projection depends on balances and expenses from Cash Flow. |
| Action Center | Completed | Nine task conditions, list and Kanban views, deterministic priorities, scoped assignments, status actions, notifications, audit history, read-only AI recommendations, and seven-day shortage alerts. | Verify live AI recommendations in the release environment. |
| Customers | Completed | Customer 360 profiles, searchable and sortable directory, CSV import/export, contacts, internal notes, promises, archival, and integrated receivables and collection history. | Documents requires tenant-scoped file storage and authorization. |
| Invoices | Completed | Searchable invoice directory, independent statuses, exact GST and discounts, numbered drafts, PDF and source attachments, CSV import, reviewed AI extraction, recurring drafts, credit notes, write-offs, and invoice-linked payment and communication history. | Verify extraction against a configured provider in the deployment environment. |
| Payments | Completed | Dashboard, searchable register, manual payments by method, multi-invoice allocations, available credit, PDF receipts, private evidence, CSV export, and audited reversals. Invoice settlement invalidates prior reminder drafts and approvals. | Automated processor ingestion belongs to a separate integration. |
| Reconciliation | Completed | Mapped CSV import and preview, duplicate tracking, explainable suggestions, manual and split matches, existing-payment links, exclusions, notes, and audited unmatching. | Live bank feeds are outside the CSV workflow. |
| AI Collection | Completed | Collection priority queue, English and Tamil drafts, approval requests, scheduled follow-ups, communications, payment promises, delivery metrics, and agent activity with token usage. | Confirm live provider and mail delivery in the deployment environment. |
| Risk Intelligence | Completed | Versioned customer and invoice assessments, explicit missing history, distribution and trend charts, saved factor breakdowns, configurable thresholds, scheduled recalculation, and a read-only explanation agent. | Numeric scores use heuristic collection-priority rules. |
| Workflows | Pending | Navigation route. | Configurable triggers, conditions and actions, schedules, activation controls, execution history, and retry handling. |
| Approvals | Completed | Central dashboard and sidebar count, versioned review, six action types, assignments, expiry, approval history, idempotent execution, and two-person approval for sensitive actions. | Add new action types as Workflows and Disputes expand. |
| Cash Flow | Partially implemented | Deterministic 7-, 30-, and 60-day receivables inflow forecasts and seven-day shortage monitoring from manually confirmed cash and planned outflows. | Cash and expense ledgers, longer net forecasts, and what-if scenarios. |
| Disputes | Partially implemented | Invoice-linked cases, state transitions, and status history. | Organization-wide case register, evidence uploads, communication history, and AI summaries. |
| Reports | Partially implemented | Aging and receivables analytics on the overview. | Dedicated reports, date and customer filters, collection performance, payment behavior, and CSV/PDF exports. |
| Team Management | Partially implemented | Better Auth memberships, roles, and invitations from the workspace profile menu. | Dedicated member list, role assignment, and member status controls. |
| Audit Logs | Partially implemented | Persisted financial and AI audit events and invoice-level collection execution history. | Organization-wide audit search, filters, and views for approvals and workflow activity. |
| Settings | Pending | Navigation route and existing organization controls in the profile menu. | Organization profile, payment terms, notification and collection policies, email and AI configuration, security preferences, and integrations. |

### Phase 1 verification

The Next.js production build was verified with Webpack. Type checks passed for the frontend, backend, and database packages. Seventeen Node.js tests and three Python tests passed. The opt-in live Groq release test was skipped. Chrome verified the sidebar at widths of 1440, 820, 390, and 320 pixels, including compact keyboard tooltips, drawer focus and dismissal, pinned Settings, and active-route highlighting. The HTTP tests verified guest redirects, unknown-route responses, role restrictions, and tenant-scoped counts. The repository has no configured lint command.

### Approval Center verification

The production build, database migration and replay, and 39 Node tests passed. Chromium verified the reviewer flow at mobile and desktop widths, refreshed the pending badge after a decision in a second session, and followed approval links from Payments, Reconciliation, and AI Collection. The release checklist records delivery checks that still require the integrated release environment.

### Action Center verification

The production build, migration and replay, 43 Node tests, and both Action Center Python tests passed. Chromium verified filtering, Kanban navigation, assignment, notifications, task completion, and shortage monitoring at mobile and desktop widths. The enabled refresh worker generated and resolved a synthetic overdue task without an Action Center API read. The release checklist records live-provider verification and the Python environment limitation.

This checklist covers the workspace expansion. The original release checklist is in [Implementation checklist](../todos.md).
