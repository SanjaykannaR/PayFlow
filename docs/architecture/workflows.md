# Workflow Automation

Organization owners and admins manage workflows. A workflow is an ordered rule with one trigger, all-match conditions, and a sequence of actions and delays. An approval is a terminal step that hands a specific reminder revision to the Approval Center. The same step waits for delivery confirmation. There are no branch targets, callbacks, or workflow invocation actions.

Activation admits new occurrences into the PostgreSQL scheduler. Edits create immutable versions, and executions retain the version and authorized actor selected at admission. Deactivation stops new occurrences. Managers can cancel admitted runs through execution history until the Approval Center hands off delivery. Completed internal actions remain recorded. The scheduler checks membership before each step. The Approval Center and delivery worker verify the current human authorization and message payload before sending.

## API

Endpoints use the session cookie and the organization path `/api/v1/orgs/{orgId}/workflows`. Mutations require the trusted Origin header. All money uses strings containing whole INR paise. The catalog supplies supported variants, labels, field constraints, and reusable templates.

| Request | Body and response |
| --- | --- |
| GET `/` | Dashboard counts and workflow summaries. Supports `limit` and `after`. |
| GET `/catalog` | Rule fields, starter templates, and authorized finance managers. |
| POST `/` | A definition with `name`, `trigger`, `conditions`, and `steps`. Requires a UUID `Idempotency-Key`. Creates an inactive workflow. |
| POST `/preview` | Takes `definition` and synthetic `facts`. Returns condition matches and a plan with actions, delays, and approvals. |
| GET `/{id}` | Current definition, activation state, and next recurring execution time. |
| POST `/{id}/edit` | Takes `version` and the new `definition`. Saves the next version. |
| POST `/{id}/duplicate` | Takes the source `version`. Requires a UUID `Idempotency-Key`. Creates an inactive copy. |
| POST `/{id}/activation` | Takes `version` and `active`. Changes admission state. |
| GET `/{id}/versions` | Immutable definitions. Supports `limit` and `before` version. |
| GET `/{id}/executions` | Execution history with a status filter and UUID `after` cursor. |
| GET `/{id}/executions/{executionId}` | Trigger context identifiers, step results and errors, and approval link. |
| POST `/{id}/executions/{executionId}/cancel` | Takes an empty object. Cancels before delivery handoff. |

Validation errors return 400. The API returns 401 for missing sessions, 403 for missing roles or an untrusted origin, and 404 for resources outside the organization or workflow. Stale versions, reused keys with different payloads, and uncancellable executions return 409.

## Execution contract

Invoice creation includes drafts. Payment receipt uses the committed payment and its initial set of allocations. A split payment admits one occurrence per allocated invoice, while unapplied credit admits one customer-level occurrence. Risk events compare the previous and current numeric scores. Invoice date triggers use configurable day offsets, including day 16 for an invoice overdue by more than 15 days. Due dates and schedules use India Standard Time. Time-based scans resume from the activation date, deduplicate by occurrence, and ignore settled and cancelled invoices. Recurring schedules coalesce missed slots into one catch-up run.

Conditions use current receivables and the latest risk snapshot when execution begins and again after a delay. On payment, invoice conditions use the allocated invoice. Outstanding amount uses the customer ledger when no invoice is present. Dispute status uses the triggering dispute or prioritizes an active dispute over older cases. Payment history counts cash-settled invoices and late settlements. Set the customer category in Customer 360. Missing values fail comparisons. Approvals and other scoped actions recheck eligibility when they execute.

The scheduler claims with row locks, advances a step in the same transaction as its internal effects, and persists a lease before AI calls. Recovery checks for a committed draft before retrying. Timeouts, bounded retries, and redacted errors are recorded in execution history. Dry runs use synthetic facts and evaluate the same conditions without reserving work or invoking AI or delivery.

The notification action writes to the Action Center inbox. An internal report is saved in the execution history. A scheduled follow-up appears in AI Collection and follows its existing drafting and approval policy.

Run `pnpm --filter @payflow/backend test:workflows` against a migrated disposable database and local backend. Set `PAYFLOW_WORKFLOW_WORKER=0` on that backend so the suite controls execution timing. Set `TEST_FRONTEND_URL` and `PAYFLOW_TEST_WORKFLOW_BROWSER=1` to include the Chromium test.
