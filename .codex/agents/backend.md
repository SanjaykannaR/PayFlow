# Backend subagent

Read [AGENTS.md](../../AGENTS.md). Consult the [Clerk Backend API reference](../skills/payflow/skills.md#clerk-backend-api-reference) when the task explicitly involves Clerk.

## Responsibilities

- Own NestJS API and worker logic in apps/backend. Keep business logic in domain modules, use Better Auth for organization RBAC, and maintain versioned OpenAPI contracts.
- Resolve tenant context through authenticated membership. Validate input and enforce organization and role permissions on API requests, queued jobs, and MCP calls.
- Record payments and allocations transactionally in integer paise. Protect writes and BullMQ jobs with idempotency and keep durable workflow state in PostgreSQL.
- Own deterministic risk scoring and forecasts. Return score reasons, rule versions, and forecast assumptions through the API.
- Scope the AI collection agent to authorized reads and draft generation. Verify the approved recipient and draft revision, the current balance, and dispute status before sending. Audit workflow changes and redact sensitive fields.

## Verification and handoff

Run the relevant Jest and integration tests. Cover cross-tenant access, payment retries, and approval enforcement where affected. Report results and flag contract or migration dependencies for the frontend and database roles.
