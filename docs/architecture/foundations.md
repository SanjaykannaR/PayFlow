# Foundation decisions

| Decision | Rationale and consequences |
| --- | --- |
| NestJS modular monolith and a separate Python AI service | Keep financial authorization and transactions in one backend. The Python service can evolve independently and returns drafts to the API. |
| Tenant ownership anchored by organization ID | Resolve scope from authenticated membership. Carry organization IDs through records, composite foreign keys, background jobs, and MCP requests. The initial migration creates the tenant anchor. Phase 2 must map Better Auth organizations to this stable ID when defining membership and session handling. |
| INR stored as integer paise | Store amounts using a PostgreSQL integer type sized for the domain, serialize money as decimal strings, and perform arithmetic without floating-point rounding. Document invoice rounding before introducing invoice writes. |
| Transactional outbox and persisted operation keys | Commit state and work intent in the same PostgreSQL transaction. Publish to BullMQ using a stable job ID. A retry checks persisted action state and reconciles uncertain delivery. |
| Human approval for AI-originated actions | Give the AI service scoped reads. Persist approval for an exact reminder revision and recipient. The worker rechecks revision, permission, balance, and dispute state before delivery. |

## API contract

The initial API exposes `GET /api/v1/health`, returning HTTP 200 with `{"status":"ok"}` when the process can serve requests. This is a liveness check. OpenAPI JSON is available at `/api/v1/docs-json` and interactive documentation at `/api/v1/docs`. The Python service has its own internal `GET /health` endpoint.

Business routes will use `/api/v1/orgs/{orgId}`. Organization scope comes from authenticated membership. Resource IDs are UUIDs, timestamps use ISO 8601, and INR amounts are decimal strings representing integer paise. Use explicit actions for issuing invoices, approving reminders, and sending approved reminders. Require an idempotency key for retriable payment writes and reminder sends. Return HTTP 202 and a resource identifier for queued actions. Define request schemas, error codes, list filters, pagination, and permission requirements in OpenAPI as each resource is implemented.
