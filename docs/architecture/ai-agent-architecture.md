# AI agent architecture and assessment

## Workload and trust boundaries

The contest application is a prototype that handles tenant-scoped financial data and can queue external reminder emails. Therefore, approval, access checks, input validation, ledger writes, and delivery state belong in NestJS and PostgreSQL. The Python service proposes text or explanations. It has no direct database credentials and no MCP tools for direct payment, invoice, membership, or delivery mutation. Collection context and draft writes use an expiring capability bound to a persisted collection run, organization, actor, and invoice. NestJS validates the draft and records the authorized human decision before an email can be queued.

CrewAI collection, dispute, risk, cash-flow, Action Center, overview, and invoice-extraction flows use the configured Groq OpenAI-compatible provider. Some AI endpoints return advisory text. Deterministic code remains authoritative for risk scores, forecasts, invoice totals, and eligibility. Model output is schema-validated where structured input/output is used and rendered as untrusted text. No hidden model reasoning is stored in audit logs.

## Ten design categories

| Category | Current assessment | Evidence, risk, and upgrade trigger |
| --- | --- | --- |
| Rate limiting | Deferred | There is no application-wide per-user or per-organization request limiter or token budget. Authenticated users with AI permissions can request model-backed work. Add shared rate/concurrency/spend limits before public or multi-instance exposure. |
| Retry and fault tolerance | Partly implemented | Email delivery uses persisted queue state, stable message identifiers, bounded processing, and an `uncertain` state for ambiguous outcomes. Collection draft retries and workflow recovery are persisted. Provider-wide circuit breaking and a shared retry budget are not present. |
| Caching | Limited and scoped | Overview insights reuse eligible organization-scoped results keyed by a digest of period and financial signals. AI drafting and explanations are not semantically cached because customer facts and permissions can change. Add no shared cache without tenant-aware identity and invalidation tests. |
| Asynchronous processing | Implemented for consequential email and scheduled work, partial for inference | Approval-gated email delivery and several scheduled projections persist their state. Collection submission and several explanations call the AI service synchronously and can occupy an API request for an extended timeout. Move these to durable jobs if measured latency or load requires it. |
| Token, context, and cost management | Partial | CrewAI iteration counts are bounded and context is selectively assembled. No tenant token reservation, hard spend limit, usage budget, or repository-verified provider quota/pricing is present. Do not infer account quotas or model prices from code. Add usage accounting and configured caps before broad paid usage. |
| Observability | Partial | Correlation IDs, redacted audit activity, sanitized run outcomes, and delivery histories support per-operation review. There is no complete metrics/tracing/alerting stack or operational SLO. Add external monitoring and ownership before deployment. |
| Security and privacy | Implemented for core action boundaries, still needs deployment review | MCP tool allowlists, short-lived run capabilities, tenant-derived context, human approval, server-side output validation, secret separation, and scoped audit are present. The deployment must still validate TLS, key rotation, outbound network policy, provider data handling, and public-ingress controls. |
| Idempotency and state | Implemented for financial writes and delivery flows | Payment, approval, workflow, and delivery paths persist keys or versioned state and test replays. SMTP does not promise exactly-once delivery. Ambiguous delivery is held for operator reconciliation. |
| Evaluation and testing | Partial | Deterministic rules, mocked AI responses, tenant/security integration tests, and end-to-end browser paths are tested. There is no versioned model-quality/adversarial benchmark suite or routine live-provider gate. Add representative multilingual and prompt-injection cases before enabling new models or providers. |
| Scalability | Prototype baseline | Queries use organization scoping, selected indexes, limits, and cursors. No load profile, throughput target, provider capacity plan, database saturation test, or recovery-point objective is established. Measure these before serving production traffic. |

## Provider and configuration notes

`GROQ_API_KEY`, `GROQ_MODEL`, and `COLLECTIONS_AI_URL` configure the current integration. Secrets stay in the backend/AI service environment and are not exposed to browser settings. This repository does not verify current provider price, quota, regional processing policy, or contract terms. The deployment owner must confirm those from the active provider account and current documentation before enabling live calls. Keep live-provider tests opt-in and use synthetic data.

## Verification

The Python test command is `PYTHONPATH=services/ai/src uv run --locked --project services/ai python -m unittest discover -s services/ai/tests`. The repository also includes backend integration tests that exercise scoped MCP calls, simulated model plans, output validation, approvals, retries, and sandbox delivery. Test results and environment limits are in [the contest readiness report](../contest/readiness-report.md).
