# PayFlow AI system and data map

## Runtime architecture

PayFlow is a modular monolith with separate web and AI processes. The Next.js app renders authenticated workspaces and proxies organization API requests. NestJS owns identity integration, tenant authorization, business rules, and financial writes. PostgreSQL is the source of truth. Redis and BullMQ support queued email delivery. The Python FastAPI service uses CrewAI and the Groq OpenAI-compatible API for selected drafting and explanation tasks. The AI service reaches financial data only through short-lived, run-scoped MCP capabilities issued by NestJS.

```text
Browser
  -> Next.js frontend
      -> NestJS /api/auth and /api/v1 organization APIs
          -> PostgreSQL payflow schema
          -> Redis/BullMQ delivery worker
          -> FastAPI internal AI endpoints
              -> authorized NestJS MCP tools
          -> configured SMTP transport
```

NestJS resolves the organization from the authenticated member relation on every organization request. An organization ID in a URL selects the requested tenant and is never sufficient authorization. The organization and actor are revalidated by background workers before consequential actions. The active organization stored in Better Auth session state is a navigation preference only.

## Database relationships

The canonical schema is [packages/db/src/schema.ts](../../packages/db/src/schema.ts). Migrations live in [packages/db/migrations](../../packages/db/migrations). Tenant-owned records carry an `organization_id`; relationships between tenant-owned rows use composite organization-aware foreign keys where supported.

| Area | Main relationships |
| --- | --- |
| Identity | `organizations` has many `member` and `invitation` rows. A member points to a Better Auth `user` and carries an organization role and suspension state. `organization_preferences` stores validated organization defaults. |
| Customers | `customers` belongs to an organization and has `customer_contacts`, `customer_notes`, and `payment_promises`. |
| Invoices | `invoices` belongs to one organization and customer. `invoice_items`, `invoice_documents`, `invoice_credits`, and `recurring_invoices` use tenant-scoped invoice references. `invoice_number_sequences` controls tenant-specific numbering. |
| Payments | `payments` belongs to an organization and customer. `payment_allocations` links one payment to one or more invoices. `payment_actions` records idempotent reversals, and `payment_evidence` stores private files. |
| Reconciliation | `bank_imports` owns `bank_transactions`. `reconciliation_events` records the match, exclusion, note, approval and unmatch history that affects payments and invoices. |
| Risk and disputes | `risk_thresholds`, `risk_assessments`, and `risk_schedules` are organization scoped. `disputes` references an invoice and has tenant-scoped history, evidence, activity, and resolution rows. |
| Collections and approvals | `collection_runs` references an invoice. Runs create `reminder_drafts` and version history, approvals, deliveries, and delivery attempts. `approval_requests`, versions, and events represent reviewable actions such as payment reversals and reconciliation decisions. |
| Work management | `workflows` have immutable `workflow_versions` and `workflow_executions`. `action_tasks` have history and notifications. Cash inputs and forecasts live in `cash_settings`, `cash_entries`, occurrences, invoice-date assumptions, commands, and snapshots. |
| Reporting and audit | `report_configurations` stores actor-scoped saved reports. `audit_events` stores organization-scoped append-oriented activity and correlation metadata. |

INR is stored as integer paise. API money values are decimal strings representing whole paise. Forecasts and risk scores are deterministic, versioned calculations. Live AI text is advisory and cannot perform a financial mutation.

## API map

All financial endpoints are rooted at `/api/v1/orgs/{orgId}`. The route and permission definitions are in the NestJS module controllers and the matching contracts below.

| Workspace | API family | Contract |
| --- | --- | --- |
| Overview | `/analytics/overview`, `/analytics/overdue-count`, `/analytics/insights` | [Financial intelligence](financial-intelligence.md) |
| Customers | `/customers`, contacts, notes, promises, imports, exports | [Customers](customers.md) |
| Invoices | `/invoices` and explicit issue, credit, close, document, recurrence, and extract actions | [Receivables](receivables.md) |
| Payments | `/payments` and explicit record, allocation, reverse, receipt, and evidence actions | [Payments](payments.md) |
| Reconciliation | `/reconciliation` imports, previews, transactions, and review actions | [Reconciliation](reconciliation.md) |
| Risk Intelligence | `/risk` dashboard, assessments, thresholds, and history | [Risk Intelligence](risk-intelligence.md) |
| AI Collection | `/collection-runs`, `/reminder-drafts`, `/reminder-deliveries`; internal `/collections/mcp` | [Collections](collections.md) and [Collection workspace](collection-workspace.md) |
| Approvals | `/approval-requests` and reviewer decisions | [Approval Center](approval-center.md) |
| Action Center | `/action-center` tasks, notifications, and cash plan | [Action Center](action-center.md) |
| Workflows | `/workflows` definitions, versions, previews, and executions | [Workflows](workflows.md) |
| Cash Flow | `/cash-flow` balances, assumptions, entries, and snapshots | [Cash Flow](cash-flow.md) |
| Disputes | `/disputes` cases, evidence, activity, and resolutions | [Disputes](disputes.md) |
| Reports | `/reports` data, exports, and saved configurations | [Reports](reports-contract.md) |
| Team Management | `/team` membership and invitation actions | [Team Management](team-management.md) |
| Audit Logs | `/audit-events` read and authorized CSV export | [Audit Logs](audit-logs.md) |
| Settings | `/settings` organization profile and preferences, plus bounded integration tests | [Settings](settings.md) |

Better Auth endpoints remain under `/api/auth`. API health is `/api/v1/health`; OpenAPI JSON and UI are `/api/v1/docs-json` and `/api/v1/docs`.

## Environment and deployment boundary

Configuration examples are in [.env.example](../../.env.example). Secrets are environment-managed and should be supplied by a deployment secret store. The repository has a local Compose stack and GitHub Actions CI. It does not declare or provision a production hosting target, public domain, production SMTP provider, managed database, backup service, or alerting/observability stack. Deployment requirements and blockers are recorded in [deployment readiness](../runbooks/deployment-readiness.md).
