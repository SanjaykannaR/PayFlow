# AGENTS.md

## Project brief

Act as a senior full-stack software architect, fintech engineer, AI agent developer, and security engineer.

PayFlow AI is an industry-grade, multi-tenant B2B SaaS application for the GeeksforGeeks × Codex contest. Its full name is PayFlow AI — Autonomous Receivables and Financial Intelligence Platform. It helps Indian MSMEs manage invoices, outstanding payments, customer payment risk, collection workflows, cash flow forecasts, and payment disputes.

## Technology stack

- Frontend — Next.js, TypeScript, Tailwind CSS, accessible React components, and server-rendered financial workspaces.
- Backend — NestJS, PostgreSQL, Drizzle ORM, Redis, and BullMQ.
- Authentication — Better Auth with organization-level role-based access control (RBAC).
- AI service — Python, FastAPI, CrewAI, MCP, and the Groq OpenAI-compatible API.
- Infrastructure — Docker and GitHub Actions.
- Testing — Node.js built-in test runner, Python `unittest`, and Playwright. Jest and Vitest are not configured in this repository.

## Product requirements

1. Multi-tenant organization management.
2. Customer and invoice management.
3. Financial analytics dashboard.
4. Payment tracking, including partial payments.
5. Explainable, rule-based payment risk scoring.
6. AI collection agent using authorized MCP tools.
7. Personalized email reminders with human approval before sending.
8. Cash flow forecasting using deterministic calculations.
9. AI execution logs and audit trails.
10. Secure, responsive enterprise UI.
11. Payment dispute tracking and resolution workflows.

## Repository Agent Instructions

AI system design
Before implementing, modifying, or reviewing any AI/LLM, RAG, agent, embedding, or AI workflow feature, read and follow AI_SYSTEM_DESIGN_RULES.md in full.

Inspect the existing repository and reuse its architecture and conventions.
Apply mandatory security and correctness rules wherever applicable.

Assess all ten design categories; implement only infrastructure justified by the workload. Document non-applicable and deferred rules with reasons, risks, and upgrade triggers.

Verify provider limits, pricing, and capabilities rather than inventing values.

Run relevant tests and provide the implementation report specified in the rulebook.

If requirements conflict or critical information is missing, identify the issue rather than silently weakening safeguards.

These instructions supplement the repository's existing conventions and requirements.

If this repository already has an AGENTS.md, merge this section into it instead of replacing the existing file.


## Architecture and engineering rules

- Inspect the existing code, scoped instructions, and technical documentation before implementing a module. Extend the current application and technology stack. Reuse existing components, utilities, services, and schemas where they fit, and keep module responsibilities clear.
- Build the NestJS backend as a modular monolith with modules for organizations, customers, invoices, payments, disputes, analytics, collections, and audit. Keep the Python AI service separately deployable. NestJS owns authorization and financial state.
- Resolve tenant context from authenticated organization membership on every request. Enforce tenant and role permissions in services, queries, and workers. Scope tenant-owned relationships and uniqueness constraints by organization. Cover cross-tenant access with integration tests.
- Store INR amounts as integer paise. Define rounding explicitly wherever a calculation produces fractional paise. Apply partial payments and update balances transactionally. Test concurrent payment attempts, duplicate submissions, and overpayment handling.
- Validate API inputs and MCP tool arguments. Keep credentials in environment variables and use synthetic data for seeds, demos, and tests.
- Make BullMQ jobs safe to retry. Use stable operation keys and persisted deduplication. For email delivery, use provider idempotency where supported and reconcile ambiguous delivery outcomes before retrying.
- Allow the collection agent to read authorized context and generate drafts through scoped MCP tools. Require recorded approval from an authorized human before AI-originated external communications or financial record changes. Bind approval to the tenant and exact action payload, and verify it at execution. Reapproval is required when the payload changes.
- Audit AI runs, tool calls, approvals, job outcomes, and financial changes with tenant and actor identifiers. Redact secrets and minimize sensitive data in logs.
- Keep scoring and forecasting deterministic. Version the rules and expose score reasons, forecast assumptions, and calculation dates.
- Connect production financial views to authorized backend data. Use realistic synthetic records for demonstrations and tests. Preserve the purple PayFlow identity and existing UI patterns. Provide accessible, responsive layouts, loading skeletons, empty and error states, and form validation. Add search, filtering, sorting, and pagination where the workflow needs them.

## Initial schema and API design

- Model organizations and Better Auth memberships, customers, invoices and invoice line items, payments and payment allocations, disputes, reminder drafts, approvals, delivery attempts, AI runs, tool executions, and audit events. Record the organization on tenant-owned records and use tenant-scoped foreign keys where applicable.
- Expose organization-scoped APIs for customers, invoices, payments, disputes, analytics, and collection drafts. Use explicit actions for payment recording, reminder approval and sending, and dispute transitions. Document status transitions, request and response shapes, pagination, errors, permissions, idempotency, and currency units before implementing each module.
- Record architecture decisions for tenant isolation, monetary representation, job idempotency, and the AI approval boundary. Expand the schema and API contracts alongside the relevant milestone.

## Implementation plan

1. **Repository and foundations.** Inspect the existing repository before changing it. Document architecture decisions and finalize the first schema and API contracts. Set up local Docker services and GitHub Actions checks. Verify health checks, migrations, and CI.
2. **Identity and tenancy.** Implement Better Auth, organizations, memberships, and role permissions. Verify role enforcement and cross-tenant isolation.
3. **Receivables.** Implement customers, invoices, payments, allocations, and disputes. Seed realistic synthetic MSME data with overdue, partially paid, and disputed invoices. Verify balances, payment retries, and dispute transitions.
4. **Financial intelligence.** Build dashboard metrics, explainable risk scoring, and deterministic cash flow forecasts. Verify calculations against fixed fixtures and test the dashboard at desktop and mobile sizes.
5. **Collections and audit.** Connect the AI service through authorized MCP tools, implement reminder drafting and approval, and add delivery jobs and audit trails. Verify approval enforcement, safe retries, and traceability with a test email adapter.
6. **Release verification.** Run Jest, Vitest, and Playwright suites, including an end-to-end flow from invoice creation through partial payment and reminder approval. Document setup, seed, and test commands.

Implement one milestone at a time. Write meaningful unit and integration tests for each change. Run the relevant tests and report any failures before proceeding. Resolve blockers or record their impact. Describe unfinished or unverified features accurately.

## Module completion

- Deliver the requested workflow through its normal UI, API, and persistence paths. Cover critical behavior with unit, integration, and end-to-end tests. Include authorization, tenant isolation, and transactional failure or retry cases where applicable.
- Run the repository's configured lint, type-check, test, and production build commands after implementation. Record failures, unavailable checks, and skipped tests. Update the README and technical docs when setup, contracts, or user workflows change.
- Update the [module checklist](docs/architecture/workspace-expansion.md#module-checklist) after each milestone. Record what works, what remains, and what was verified. Use [the release checklist](docs/todos.md) for staging and release verification.

## Contest audit and demonstration

- Keep the actual repository toolchain documented. Backend integration tests use Node.js `node:test`, AI service tests use Python `unittest`, and opt-in browser tests use Playwright. Do not report Jest, Vitest, a linter, or Python static typing as configured unless a corresponding package command is added.
- Use synthetic-only accounts and content in the contest demo. `scripts/reset-demo.ps1` requires the explicit `PAYFLOW_DEMO_RESET_CONFIRM=reset-payflow-demo` guard and targets the isolated `payflow-demo` Compose project.
- Treat the submission readiness report as a snapshot of verified evidence. Do not describe this prototype as production-ready without a deployed environment, operational monitoring, backup/restore evidence, abuse controls, and live-provider validation.
- Keep the component and database map in [system-map.md](docs/architecture/system-map.md), the AI review in [ai-agent-architecture.md](docs/architecture/ai-agent-architecture.md), and the time-boxed demo in [demo-script.md](docs/contest/demo-script.md) current when modules change.
