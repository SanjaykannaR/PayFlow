# Risk Intelligence

All APIs are scoped to `/api/v1/orgs/{orgId}/risk`. Members can read assessments. Owners and admins can request a recalculation, run the explanation agent, and change thresholds from a trusted origin.

| Endpoint | Contract |
| --- | --- |
| GET /dashboard | Active-customer totals, category counts and outstanding paise, five weekly category snapshots, current highest-risk open invoices, latest score/category changes, and thresholds. |
| GET /customers | Search by customer name and filter by category. Supports UUID cursor and limit. |
| GET /customers/{id} | Latest assessment, current invoice/promise/dispute records, recent payment behavior, agent report, and assessment timeline. Optional `before` is a snapshot UUID for older history. |
| GET /customers/{id}/assessments/{assessmentId} | Saved historical snapshot, including the exact factor evidence and threshold revision. |
| POST /customers/{id}/assess | Recalculate and return the latest snapshot. An unchanged assessment reuses its latest snapshot. |
| PUT /thresholds | `{mediumFrom, highFrom}`. Integers with `1 <= mediumFrom < highFrom <= 100`. Changes create a threshold revision, audit event, and reassessment request for the organization. |
| POST /customers/{id}/explanation | `{assessmentId}`. Request or retrieve a read-only explanation for the current snapshot. A superseded snapshot returns 409. |

## Deterministic scoring

`collection-risk-v1` scores customer portfolios and their open invoices. Factors use the UTC calendar date and integer paise. Each normalized value is stored in basis points from 0 to 10,000. Fractions round half up. Weighted contributions are stored in hundredths of a point, and the final whole-point score rounds half up. Defaults are Low 0–34, Medium 35–69, and High 70–100. These are heuristic collection-priority indicators.

The Overview invoice-attention watchlist reports its aging-based `invoice-risk-v1` indicator. The customer and invoice assessments described here use `collection-risk-v1`.

| Factor | Weight | Normalization |
| --- | --- | --- |
| Historical late-payment rate | 30% | Cash-settled invoices paid after their due date divided by cash-settled invoices. Uses active allocations and their effective dates. Write-offs and credits do not count as cash settlements. Invoices inherit the customer's rate. |
| Current overdue period | 25% | Longest open overdue period for the customer, or the invoice's own overdue period, divided by 90 calendar days and capped at one. |
| Unpaid invoice value ratio | 20% | Current outstanding balance divided by original issued, non-cancelled invoice value. An invoice uses its own balance and original value. No issued value contributes zero. |
| Broken payment promise rate | 15% | Past-due open promises and promises kept late divided by resolved kept promises and past-due open promises. Cancelled promises are excluded. No eligible promises contributes zero and is labeled explicitly. |
| Unresolved dispute indicator | 10% | One if an open or in-review dispute exists on an eligible invoice, otherwise zero. Invoice assessments use the invoice's dispute state. |

Customers without a cash settlement and their invoices are marked **Insufficient history**. The assessment shows known contributions and a possible score range. The historical factor remains unavailable.

Snapshots store rules, threshold revision, factor evidence, timestamps, and invoice assessments. A durable PostgreSQL schedule queues a customer in the same transaction as a relevant invoice, payment, promise, dispute, or customer change. Payment allocations and reversals also queue through invoice balance changes. A NestJS worker claims due schedules with row locks, retries failures, and schedules the next assessment for UTC midnight to detect newly overdue invoices and missed promises. Counts and scores use the latest completed assessment. Weekly trends use the last available category at each observation date.

The CrewAI agent receives only bounded factor IDs and qualitative signal levels for the requested snapshot. It can prioritize supported factors and choose compatible recommendations from an approved catalog. NestJS resolves the selections into qualitative explanations and records the run and result for that snapshot. The deterministic score and reasons remain the source of truth when the agent is unavailable.
