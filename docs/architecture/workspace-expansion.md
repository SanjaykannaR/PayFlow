# Workspace expansion

## Phase 1 API contracts

Both endpoints use a Better Auth session cookie and an organization UUID. Invalid UUIDs return 400, missing sessions return 401, and insufficient access or nonmembership returns 403. Responses contain whole-number record counts. These are read-only requests with no pagination, currency fields, or idempotency keys.

| Endpoint | Access | Response |
| --- | --- | --- |
| `GET /api/v1/orgs/{orgId}/analytics/overdue-count` | Organization member | `{ "count": 0 }`. Counts issued invoices with a positive balance and a due date before the current UTC date, including disputed invoices. |
| `GET /api/v1/orgs/{orgId}/reminder-drafts/pending-count` | Organization owner or admin | `{ "count": 0 }`. Counts draft revisions that can be approved. The recipient must still match the billing email, the current revision must have no approval record, and the issued invoice must have a positive balance with no open or in-review dispute. |

The Action Center badge adds overdue invoice alerts and pending reminder approvals the viewer can access. An invoice alert and a draft approval are separate items. The Approvals badge shows the pending draft count. Badges are hidden for zero, when there is no selected organization, and when a required count is unavailable. Counts refresh with workspace data after existing invoice and reminder actions and on organization switches.

The new routes require an authenticated user with a selected organization membership. AI Collection, Workflows, Approvals, Team Management, Audit Logs, and Settings also require an owner or admin role. The approval count API enforces the same permissions independently.

## Implementation checklist

| Phase | Status | Scope and backend dependencies |
| --- | --- | --- |
| 1. Navigation foundation | Implemented | Grouped navigation, protected module routes, responsive drawer, compact controls, and live counters. Dedicated pages indicate where features are still under development. |
| 2. Receivables expansion | Partially implemented | Customer 360 and enterprise Invoices are available. The dedicated Payments and Reconciliation workspaces remain open. |
| 3. AI and automation | Pending | Extend Action Center, AI Collection, Risk Intelligence, and Approvals. Implement configurable Workflows. |
| 4. Financial intelligence | Pending | Build dedicated Cash Flow, Disputes, and Reports workspaces. |
| 5. Administration | Pending | Build Team Management, Audit Logs, and organization Settings. |
| 6. Quality assurance | Pending | Extend integration, tenant isolation, responsive, and performance coverage as each module ships. |

### Module checklist

Completed covers the current scope. Partially implemented means some requested functionality is available through a dedicated page, an existing workflow, or an API. Pending means the dedicated workflow is still open.

| Module | Status | Available now | Remaining work |
| --- | --- | --- | --- |
| Overview | Completed | Date-filtered KPI comparisons, aging and inflow forecasts, trends, customer risk, priority queues, collection activity, transaction history, drill-downs, CSV export, and optional audited AI insights. | Net cash projection depends on balances and expenses from Cash Flow. |
| Action Center | Partially implemented | Overdue invoice and authorized approval counts. | Prioritized task feed, recommendations, and task-level quick actions. |
| Customers | Completed | Customer 360 profiles, searchable and sortable directory, CSV import/export, contacts, internal notes, promises, archival, and integrated receivables and collection history. | Documents requires tenant-scoped file storage and authorization. |
| Invoices | Completed | Searchable invoice directory, independent statuses, exact GST and discounts, numbered drafts, PDF and source attachments, CSV import, reviewed AI extraction, recurring drafts, credit notes, write-offs, and invoice-linked payment and communication history. | Verify extraction against a configured provider in the deployment environment. |
| Payments | Partially implemented | Organization-wide list and detail APIs, invoice-level recording and history, and transactional partial payments. | Dedicated payment register and recording UI, payment method and reference fields, and searchable transaction history. |
| Reconciliation | Pending | Navigation route. | Bank CSV import, transaction deduplication, unmatched items, and manual and suggested invoice matching. |
| AI Collection | Partially implemented | Invoice-level AI reminder drafting and execution history. | Overdue monitoring, collection priority queue, follow-up scheduling, communication timeline, and payment promises. |
| Risk Intelligence | Partially implemented | Deterministic invoice scores and reasons for the dashboard watchlist. | Customer-level risk, historical payment behavior, distribution charts, and recommended collection actions. |
| Workflows | Pending | Navigation route. | Configurable triggers, conditions and actions, schedules, activation controls, execution history, and retry handling. |
| Approvals | Partially implemented | Eligible draft count and invoice-level reminder editing, approval, and delivery with revision checks. | Central approval queue, rejection workflow, and approval history view. |
| Cash Flow | Partially implemented | Deterministic 7-, 30-, and 60-day receivables inflow forecasts. | Cash balances, expenses, 90-day forecasts, scenarios, and shortage alerts. |
| Disputes | Partially implemented | Invoice-linked cases, state transitions, and status history. | Organization-wide case register, evidence uploads, communication history, and AI summaries. |
| Reports | Partially implemented | Aging and receivables analytics on the overview. | Dedicated reports, date and customer filters, collection performance, payment behavior, and CSV/PDF exports. |
| Team Management | Partially implemented | Better Auth memberships, roles, and invitations from the workspace profile menu. | Dedicated member list, role assignment, and member status controls. |
| Audit Logs | Partially implemented | Persisted financial and AI audit events and invoice-level collection execution history. | Organization-wide audit search, filters, and views for approvals and workflow activity. |
| Settings | Pending | Navigation route and existing organization controls in the profile menu. | Organization profile, payment terms, notification and collection policies, email and AI configuration, security preferences, and integrations. |

### Phase 1 verification

The Next.js production build was verified with Webpack. Type checks passed for the frontend, backend, and database packages. Seventeen Node.js tests and three Python tests passed. The opt-in live Groq release test was skipped. Chrome verified the sidebar at widths of 1440, 820, 390, and 320 pixels, including compact keyboard tooltips, drawer focus and dismissal, pinned Settings, and active-route highlighting. The HTTP tests verified guest redirects, unknown-route responses, role restrictions, and tenant-scoped counts. The repository has no configured lint command.

This checklist covers the workspace expansion. The original release checklist is in [Implementation checklist](../todos.md).
