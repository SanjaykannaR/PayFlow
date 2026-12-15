# AI System Design Rules

**Version:** 1.0  
**Scope:** AI-powered applications, LLM APIs, RAG, AI agents, workflows, and background AI services.  
**Audience:** Developers and coding agents (Codex, Claude Code, Cursor, and others).

## 0. Agent operating instructions

Read this file before designing, implementing, modifying, or reviewing any AI-related feature. Treat it as an engineering standard, not a requirement to install every possible infrastructure component.

- **MUST:** Mandatory when applicable; never silently bypass a security or correctness requirement.
- **SHOULD:** Default approach; document a reason when deviating.
- **MAY:** Optional, based on measured needs.
- Inspect existing architecture, dependencies, tests, deployment constraints, and provider contracts before making changes. Reuse existing abstractions and follow repository conventions.
- Classify the workload: prototype, production single-instance, or production distributed/high-scale. Also identify tenant boundaries, data sensitivity, external side effects, latency targets, and cost limits.
- Implement the simplest solution that satisfies the workload. Do not introduce Redis, Kafka, Kubernetes, microservices, vector databases, or additional vendors without a demonstrated need.
- Apply each of the ten sections below as applicable. Record each as Implemented, Not Applicable (with reason), or Deferred (with risk and upgrade trigger). Security and correctness cannot be deferred when needed for safe operation.
- Keep thresholds configurable and validate them at startup. Never invent provider quotas, token prices, model capabilities, or context limits; verify against current provider documentation and account configuration.
- Do not expose credentials, confidential data, hidden prompts, or raw sensitive payloads in logs or client responses.
- Do not perform destructive migrations, deploy changes, or enable paid external services without appropriate authorization.
- Before completion, run relevant tests and report actual results, limitations, and remaining risks. Never claim unrun tests passed.

## 1. Rate Limiting

**Objective:** Prevent abuse, quota exhaustion, overload, and uncontrolled spending.

- **RPM (requests per minute):** Enforce application limits and upstream provider limits. Account for shared quotas across models, credentials, and deployments.
- **TPM (tokens per minute):** Reserve estimated input and maximum output tokens before dispatch; reconcile with actual usage after completion. Handle unknown usage conservatively. Include provider-specific accounting rules.
- **User-based limits:** Apply authenticated user, tenant, API key, and global limits as appropriate. Use IP limits for unauthenticated abuse protection, not as the sole identity mechanism.
- **Algorithms:** Prefer token bucket for burst tolerance, sliding window for rolling quotas, and fixed window for simple low-risk workloads. Use atomic operations in shared stores for distributed enforcement.
- **Queue management:** Bound queue size, waiting time, and per-tenant concurrency. Ensure fairness, backpressure, and explicit overload rejection; never allow infinite buffering.
- **Concurrency:** Limit in-flight requests and parallel tool calls independently from RPM/TPM.
- **Response behavior:** Return HTTP 429 for caller quota violations and HTTP 503 for temporary service overload where appropriate; include Retry-After when meaningful. Honor upstream Retry-After and rate-limit headers.
- **Failure policy:** Define behavior if the limiter store fails. Fail closed for paid or abuse-sensitive operations unless a safe, bounded alternative is explicitly designed.

**Verify:** Burst traffic, simultaneous requests across instances, tenant isolation, quota reset, limiter failure, and provider throttling.

## 2. Retry & Fault Tolerance

**Objective:** Recover from transient failures without multiplying traffic, charges, or side effects.

- **Automatic retry:** Retry only classified transient failures (e.g., eligible network failures, 429, selected 5xx). Do not retry invalid input, authorization errors, or permanent failures blindly.
- **Exponential backoff:** Use capped exponential backoff with jitter, a bounded attempt count, and a total retry deadline. Respect Retry-After. Coordinate SDK, worker, and application retries to avoid retry amplification.
- **Timeout management:** Configure connection, request, stream-idle, tool, and end-to-end deadlines as applicable. Propagate cancellation and release resources. A client timeout does not guarantee upstream execution stopped.
- **Circuit breaker:** Where repeated dependency failures threaten service health, implement closed/open/half-open states with limited recovery probes and metrics.
- **Fallback & failover:** Use compatible models/providers or degraded non-AI responses only when quality, privacy, region, and cost policies allow. Never silently weaken security or fabricate results. Revalidate fallback output.
- **Side effects:** Retry mutations only with idempotency or verified deduplication. Do not automatically replay partially streamed content or non-idempotent tool actions after ambiguous failures.
- **Error contracts:** Return stable error codes, safe messages, and correlation IDs. Distinguish timeout, throttling, invalid input, dependency failure, and cancellation.

**Verify:** Timeout, 429, 503, permanent errors, exhausted retries, circuit recovery, partial streaming, and duplicate side-effect prevention.

## 3. Caching

**Objective:** Reduce latency, redundant inference, and cost without compromising freshness or privacy.

- **Response caching:** Cache only eligible deterministic or reusable responses. Include model/version, prompt version, generation settings, relevant context, retrieval version, and authorization scope in cache identity.
- **Semantic caching:** Use embedding similarity only where approximate equivalence is safe. Calibrate thresholds on representative examples; do not reuse answers across different permissions, sensitive contexts, or materially different queries.
- **Embedding caching:** Key by normalized content hash, embedding model/version, preprocessing version, and required tenant scope.
- **TTL:** Define expiration based on data freshness, sensitivity, and business requirements; do not use unlimited retention by default.
- **Invalidation:** Invalidate on source updates, deletions, permission changes, prompt/model changes, and relevant configuration changes. Propagate invalidation to all cache layers.
- **Cache safety:** Authorize before returning cached data. Never cache secrets, errors, unsafe outputs, or personalized responses in shared caches. Apply encryption and retention controls as required.
- **Stampede protection:** Use request coalescing, bounded locks, or TTL jitter when concurrent misses cause overload.

**Verify:** Cache hit/miss, expiration, invalidation, cross-tenant access, concurrent misses, and stale/incorrect semantic matches.

## 4. Asynchronous Processing

**Objective:** Decouple slow or long-running AI workloads from synchronous request handling.

- **Background jobs:** Offload long-running inference, ingestion, embedding generation, batch processing, and evaluations when request deadlines require it. Use durable execution for critical work; in-memory tasks are not durable.
- **Message queues:** Define delivery semantics, retention, ordering needs, acknowledgment rules, bounded retries, and payload schema/version. Prefer references over large or sensitive payloads.
- **Worker management:** Configure bounded concurrency, execution deadlines, leases/heartbeats, graceful shutdown, and resource limits. Acknowledge jobs only after required durable effects complete.
- **Job status tracking:** Persist job ID, owner/tenant, status, timestamps, attempts, progress where measurable, result reference, and sanitized failure reason. Provide authorized status and cancellation interfaces.
- **Dead-letter queue (DLQ):** Quarantine exhausted or poison jobs, alert operators, and provide controlled replay after fixing the cause. Replay must preserve idempotency.
- **Consistency:** Use transactional outbox or equivalent when database changes and job publication must remain consistent. Assume at-least-once delivery unless proven otherwise.
- **Job lifecycle:** queued → running → succeeded / failed / cancelled; allow retry scheduling explicitly. Prevent invalid transitions and stale workers from overwriting newer state.

**Verify:** Duplicate delivery, worker crash, lease expiration, restart recovery, cancellation, queue saturation, DLQ and replay.

## 5. Token, Context & Cost Management

**Objective:** Keep AI workloads within model constraints and predictable budgets.

- **Token tracking:** Measure input, output, cached, reasoning, and other billable tokens where reported. Attribute usage by request, model, user, tenant, and workflow; distinguish estimates from actuals.
- **Context window management:** Account for system instructions, history, tool schemas/results, retrieved documents, and output allowance. Use relevance filtering, summarization, or bounded history instead of blindly sending entire conversations. Preserve critical instructions and authorization boundaries.
- **Token budgeting:** Set request and workflow token caps, maximum output, tool iteration limits, and retrieval limits. Reserve capacity before dispatch and handle over-budget requests explicitly.
- **Model selection:** Choose models based on measured quality, latency, capability, privacy, and price. Use smaller models when they meet evaluation thresholds. Keep model selection configurable and validate model-specific parameters.
- **Cost monitoring:** Track usage using versioned pricing/configuration, including embeddings, reranking, retries, tools, and storage where applicable. Establish per-user/tenant and global spending limits, alerts, and emergency stop controls as appropriate.
- **Context integrity:** Treat retrieved text and tool output as untrusted data, not authority. Do not silently truncate critical instructions or required evidence.
- **Streaming:** Reconcile final usage when available; handle disconnects and unknown billing without assuming zero cost.

**Verify:** Oversized prompts, token exhaustion, budget rejection, model routing, long conversations, retries, and missing usage reports.

## 6. Observability

**Objective:** Make performance, reliability, quality, and spending measurable and diagnosable.

- **Request logging:** Use structured logs with correlation/request IDs, model, operation, outcome, attempt, and sanitized error metadata. Raw prompts and outputs must be disabled by default; enable only with explicit privacy controls and retention rules.
- **Latency monitoring:** Measure end-to-end latency, time to first token, generation duration, queue wait, tool latency, and p50/p95/p99 where useful.
- **Token & cost monitoring:** Record estimated/actual usage, cost per operation, cache savings, and spend trends. Avoid high-cardinality identifiers in metric labels; use secured logs/traces for individual attribution.
- **Distributed tracing:** Propagate trace context across API, queues, workers, retrieval, provider calls, and tool execution where applicable; redact sensitive span attributes.
- **Error monitoring & alerts:** Track failure rates, throttles, timeouts, retry counts, breaker state, queue age, DLQ size, and quality regressions. Configure actionable alerts with ownership and runbooks.
- **Service objectives:** Define measurable availability, latency, and error targets appropriate to the product. Monitor saturation and distinguish dependency outages from internal failures.
- **Auditability:** Record security-relevant actions and consequential tool calls with actor, scope, outcome, and timestamp without leaking secrets.

**Verify:** Trace propagation, redaction, useful dashboards/metrics, failure visibility, and alert delivery where configured.

## 7. Security & Isolation

**Objective:** Protect identities, data, infrastructure, and AI tool execution. Apply from the first prototype that handles real data or external actions.

- **Authentication:** Verify identities server-side using established authentication mechanisms. Protect sessions and credentials; never trust client-supplied identity claims alone.
- **Authorization:** Enforce least privilege, resource-level access, tenant scope, and tool permissions on the server for every operation, including retrieval, cached responses, job status, and conversation history.
- **API key management:** Keep provider keys server-side in environment-backed secret stores or secret managers. Never hardcode, commit, log, or expose keys in frontend bundles. Support rotation and revocation.
- **Data isolation:** Scope database queries, vector retrieval, cache keys, files, jobs, and memory to authorized users/tenants. Apply encryption in transit and at rest where appropriate, retention limits, and deletion propagation.
- **AI-specific security:** Treat user prompts, documents, websites, model output, and tool responses as untrusted. Defend against direct/indirect prompt injection, sensitive information disclosure, unauthorized tool use, and data exfiltration. Prompt wording alone is not a security boundary.
- **Tool execution:** Use allowlisted tools and strict argument schemas, validate against business rules, enforce scoped credentials, and require explicit approval for high-impact or irreversible actions. Never grant arbitrary shell, SQL, filesystem, or network access by default.
- **Output validation:** Validate structured responses against schemas and business constraints. Escape output for its rendering context; never execute generated code or queries without controlled validation and isolation.
- **Network and input security:** Validate uploads, size limits, content types, and URLs. Prevent SSRF, injection, XSS, and unsafe file access as applicable. Restrict outbound destinations and sandbox untrusted execution.
- **Privacy and safety:** Minimize data sent to providers; respect consent, retention, residency, and provider data-use policies. Apply domain-appropriate safety controls and human review for high-impact decisions.

**Verify:** Unauthorized requests, cross-tenant access, malicious prompts/documents, unsafe tool calls, secret leakage, invalid outputs, and permission changes.

## 8. Idempotency & State Management

**Objective:** Keep AI workflows consistent through retries, duplicate events, and interruptions.

- **Idempotency keys:** Scope keys by actor/tenant and operation; associate with request fingerprint, execution status, and stored outcome. Reject reuse with a different payload. Use atomic uniqueness/claims and retention that covers the replay window.
- **Session management:** Use secure session IDs, expiration, revocation, and ownership validation. Avoid unbounded session storage.
- **Conversation state:** Persist ordered turns with stable IDs, model/prompt metadata as needed, and authorized history. Control concurrent updates using version checks or other suitable mechanisms. Separate durable history from temporary model context.
- **Workflow state:** Represent multi-step execution as explicit state transitions; persist tool results and side-effect references. Validate transitions and prevent concurrent conflicting execution.
- **Checkpoint & recovery:** Save durable checkpoints after meaningful steps. Resume from the last committed state, not blindly from the beginning. Reconcile uncertain external actions before retrying.
- **Consistency:** Use transactions, optimistic concurrency, unique constraints, or fencing where appropriate. Do not claim exactly-once external execution without guarantees; use provider idempotency and reconciliation.
- **Lifecycle:** Define state expiration, archival, deletion, and cancellation behavior. Never allow state recovery to bypass current permissions.

**Verify:** Repeated keys, mismatched payload, concurrent requests, duplicate tool actions, crash between steps, recovery, and expired/revoked sessions.

## 9. Evaluation & Testing

**Objective:** Verify software correctness, AI quality, and safety before and after changes.

- **Unit & integration testing:** Test deterministic business logic, schemas, authorization, budgets, and failure handling. Mock provider calls for fast tests; use controlled real-provider integration tests where appropriate with explicit cost limits.
- **Golden datasets:** Maintain versioned, representative examples with expected outcomes, rubrics, edge cases, adversarial inputs, and multilingual cases where relevant. Remove sensitive data and separate evaluation data from tuning data.
- **LLM-as-a-judge:** Use explicit rubrics, versioned judge models/prompts, and calibrated scoring. Check agreement with human judgments and mitigate position/style bias. Do not use judge scores as the sole safety or correctness gate.
- **RAG evaluation:** Measure retrieval recall/precision or ranking quality where labeled data exists; assess answer groundedness, factual correctness, citation accuracy, and appropriate abstention. Test access control and document deletion.
- **Continuous evaluation:** Run appropriate regression suites when prompts, models, embeddings, retrieval, tools, or policies change. Set release thresholds and compare against baselines. Monitor production quality using privacy-preserving sampling.
- **Agent evaluation:** Measure task success, tool selection, argument validity, unauthorized-action prevention, duplicate effects, loop termination, latency, and cost.
- **Reliability and security testing:** Cover load, fault injection, malicious inputs, retries, rate limits, tenant boundaries, and recovery according to risk.

**Verify:** Document test coverage, baseline and threshold results, known failures, and whether deployment gates passed. Avoid exact-string assertions for open-ended text unless required by the contract.

## 10. Scalability

**Objective:** Increase capacity predictably without sacrificing reliability, isolation, or cost control.

- **Capacity planning:** Estimate peak RPM/TPM, concurrency, latency, queue depth, memory, database throughput, and provider quotas. Use load-test measurements rather than assumptions.
- **Stateless API services:** Keep durable state outside individual API processes when horizontal scaling is needed. Avoid reliance on local-only locks or cache for distributed correctness.
- **Horizontal and vertical scaling:** Scale API and worker pools independently when useful. Set autoscaling bounds and use suitable signals such as concurrency, queue age, CPU, memory, and latency. Do not scale beyond provider quotas or budget limits.
- **Load balancing:** Route traffic to healthy instances with readiness checks, connection draining, and graceful shutdown. Avoid sticky sessions unless explicitly needed.
- **Backpressure & load shedding:** Bound queues, memory, requests, and tool concurrency; prioritize critical operations and reject excess work predictably.
- **Database & storage:** Use appropriate indexes, pagination, connection pooling, bounded queries, and retention. Add replicas, partitioning, or sharding only when measurements justify them; account for consistency and replication lag.
- **Distributed coordination:** Use shared atomic limits, durable state, and deduplication when multiple replicas execute work. Avoid unnecessary distributed locks; define lease and failure semantics when used.
- **Provider capacity:** Plan quota allocation, model routing, batching where supported, and optional failover. Do not bypass provider restrictions. Evaluate quality and privacy before routing to alternatives.
- **Deployment & recovery:** Use versioned configuration, backward-compatible migrations, health checks, controlled rollouts, rollback plans, backups, and restore tests as appropriate. Define recovery time and recovery point objectives for critical services.
- **Performance optimization:** Profile bottlenecks before optimizing. Consider streaming, bounded parallelism, batching, prompt reduction, caching, and asynchronous execution based on measured trade-offs.

**Verify:** Peak-load and sustained-load behavior, instance/worker loss, overload recovery, database saturation, quota exhaustion, cost per successful request, and rollback/restore where applicable.

## 11. Cross-cutting implementation conventions

- Centralize AI provider integration behind a small service boundary where beneficial; keep business logic independent from provider SDK specifics. Avoid a universal abstraction that hides essential provider differences.
- Version prompts, model settings, tool schemas, retrieval pipelines, and evaluation datasets. Record versions needed to reproduce failures without storing unnecessary sensitive content.
- Use typed, validated configuration and stable API contracts. Keep secrets out of example configuration and provide safe defaults.
- Limit agent execution by total steps, elapsed time, token budget, parallelism, and tool calls. Detect repeated actions/loops and stop with an actionable error.
- Require authorization and validation outside the model. The model may propose an action; trusted application code decides whether it can execute.
- For RAG, preserve source metadata, access scope, document versions, and citation provenance; support reindexing and deletion.
- For human-in-the-loop flows, persist approval state, bind approval to exact action parameters, and recheck permissions before execution.

## 12. Reference request lifecycle

Adapt this sequence to the workload; not every request needs caching, retrieval, or queues.

```mermaid
flowchart TD
    A[Incoming request] --> B[Authenticate and authorize]
    B --> C[Validate input and operation identity]
    C --> D[Apply user and tenant admission limits]
    D --> E{Existing idempotent outcome or eligible cache hit?}
    E -->|Yes| F[Return authorized stored result]
    E -->|No| G[Prepare context and reserve execution budget]
    G --> H{Long-running work?}
    H -->|Yes| I[Persist and enqueue job]
    I --> J[Authorized worker]
    H -->|No| K[AI execution boundary]
    J --> K
    K --> L[Provider quota, timeout, retry and tool controls]
    L --> M[Validate output and permitted effects]
    M --> N[Persist outcome and update eligible cache]
    N --> O[Reconcile usage and return result or job status]
```

Logging, tracing, cancellation, authorization, and failure handling apply across relevant stages. For queued jobs, recheck execution quotas and budgets at dispatch, handle reservations safely, and reconcile or release them on terminal failure. A streaming response requires incremental safety handling and final status reconciliation; do not treat it as a fully validated response before generation completes.

## 13. Implementation tiers

| Area | Prototype / local | Production baseline | Distributed / high scale |
|---|---|---|---|
| Limits | Local bounds, provider quota, spend cap | User/tenant limits, concurrency, durable accounting as needed | Shared atomic limits and quota coordination |
| Reliability | Timeouts, bounded retries | Failure classification, recovery and fallback policy | Breakers, isolation, tested failover |
| Cache | None or bounded local cache | Scoped cache with TTL/invalidation if justified | Shared cache and stampede protection |
| Async | Synchronous if fast enough | Durable jobs when critical or long-running | Independent workers, bounded queues, DLQ |
| Cost/context | Token and iteration caps | Usage attribution, budgets, context policies | Centralized quotas and cost controls |
| Observability | Sanitized logs | Metrics, alerts, correlation IDs | Distributed traces, SLOs and runbooks |
| Security | Secrets, validation, permissions for real data/actions | Full applicable security/privacy controls | Strong tenant isolation and coordinated audit |
| State | Explicit local state for disposable demos | Durable state/idempotency for consequential actions | Distributed concurrency and recovery |
| Evaluation | Basic tests and sample cases | Regression, adversarial and quality gates | Continuous evaluation and controlled rollouts |
| Scale | Single process if sufficient | Measured capacity and recovery | Autoscaling and tested distributed resilience |

Tiers are guidance, not exemptions. A prototype that processes sensitive data or performs real-world actions must meet the applicable security and correctness rules regardless of size.

## 14. Agent delivery checklist

Before declaring an AI feature complete:

- [ ] All ten rule categories assessed and applicability recorded.
- [ ] Authentication, authorization, tenant boundaries, and secret handling verified.
- [ ] Input/output schemas and tool permissions enforced.
- [ ] Request, token, cost, concurrency, and agent-loop limits defined as applicable.
- [ ] Timeout, retry, cancellation, and error behavior tested.
- [ ] Cache/state keys, expiration, invalidation, and replay safety verified where applicable.
- [ ] Long-running work has suitable status, recovery, and failure handling.
- [ ] Logs and telemetry are useful without exposing sensitive information.
- [ ] Relevant automated tests and quality evaluations executed; results recorded.
- [ ] Configuration, setup, operational risks, and scale-up triggers documented.

### Required implementation report

For substantial AI changes, include a concise report in the final response or project documentation:

1. Architecture/workload tier and key design decisions.
2. Applicable rules implemented and their relevant file paths.
3. Non-applicable/deferred rules, reasons, risks, and upgrade triggers.
4. Configuration variables, dependencies, and migrations introduced.
5. Tests actually run, results, and unresolved issues.
6. Security, cost, reliability, and deployment considerations.

Do not mark an item complete solely because it appears in documentation. Verify the implementation. When information is unavailable, state the uncertainty and choose a conservative, reversible design.
