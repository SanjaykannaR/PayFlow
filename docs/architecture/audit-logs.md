# Audit logs and activity monitoring

## Event contract

All persisted audit rows belong to an organization and are written through the shared `recordEvent` service or the authentication hooks. Rows include actor ID and type, category, action, resource type and ID, outcome, timestamp, optional correlation ID, request metadata, before/after values, and bounded additional metadata. The service redacts fields whose names indicate credentials, tokens, passwords, API keys, sessions, cookies, or banking credentials. It limits nested values and string sizes. AI events record tool or operation names and structured outcomes. Private model reasoning and raw prompts are not stored.

Categories cover authentication, customer, invoice, payment, reconciliation, risk, AI agent, approval, workflow, dispute, team, organization settings, and other financial actions. The database classifies legacy and direct Better Auth insertions as well as new shared-service events. Failed outcomes should use `status: "failed"` when the operation can be recorded safely. A failed transaction cannot commit its own failure event, so failures requiring durable recording must be written in a separate transaction.

## API and access

`GET /api/v1/orgs/{orgId}/audit-events` provides a 25-row page and filtered summary counts. Filters include inclusive UTC calendar dates, actor ID/name, category, status, resource type/ID, and text search. `page` is a one-based offset page. `GET /{eventId}` reads a single tenant-scoped event. `GET /export.csv` applies the same filters and is capped at 10,000 rows. CSV cell values are quoted and formula-prefixed values are escaped.

Every endpoint uses authenticated organization membership and the centralized `audit` capability. Finance Managers, Administrators, and Owners have access under the current permission matrix. Viewer, Accountant, and Collection Executive do not. Resource IDs are resolved only inside the requested organization. UI visibility is additional convenience and does not replace server authorization.

## Append-only and retention

The application has no audit update or delete endpoint. PostgreSQL rejects update/delete from roles other than the audit table owner or an explicitly authorized maintenance operation. The owner role remains a trusted administrative boundary and can bypass the trigger. The internal retention worker uses a transaction-local maintenance setting, deletes up to 5,000 expired rows per day, and has no user-facing invocation. `PAYFLOW_AUDIT_RETENTION_DAYS` defaults to 2,555 days, accepts `0` to disable deletion, or a value from 30 through 36,500. This retention setting is a deployment policy and should match customer, legal, and regulatory requirements. Deletion by retention is the one configured exception to append-only storage.

The current audit schema stores resource identifiers and sanitized request method, path, user-agent, and forwarded client address when supplied. Reverse-proxy configuration must overwrite forwarded headers. Avoid sending secrets, raw account details, or personal data in event metadata. The main event filters and dashboard counts are indexed by tenant, time, category, actor, and status.

## AI-system applicability

1. Rate limiting is implemented in the existing AI operation services. This module adds no provider calls.
2. Retries and fault tolerance remain with the existing workers. Retention failures retry on the next daily run.
3. Caching is not applicable to audit reads because they require current authorized records.
4. Asynchronous processing is limited to the bounded internal daily retention task. No new queue is justified.
5. Token and cost management is not applicable because the audit module performs no inference.
6. Observability and auditability are implemented through correlation IDs, outcomes, actors, request metadata, and audit records. Metrics export and alert routing remain deferred until the repository has an operational telemetry backend.
7. Security and tenant isolation are enforced per request, with role checks in the service, scoped queries, field redaction, and a maintenance-only deletion bypass. Owner access to the database remains trusted.
8. Idempotency is not applicable to audit reads. Duplicate activity records are retained because they describe separate operations.
9. Evaluation is covered by integration tests for category capture, redaction, tenant isolation, role restrictions, filtering, CSV export, and immutability through the application API.
10. Model/provider migration and failover are not applicable. This work makes no model/provider calls.
