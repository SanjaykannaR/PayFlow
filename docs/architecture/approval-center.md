# Approval Center

Approvals are scoped to `/api/v1/orgs/{orgId}/approval-requests`. Owners and admins can view requests. Assignments restrict decisions to the designated current owner or admin. Payment reversals, reconciliation proposals, and sensitive workflow actions require a different requester and approver.

| Operation | Contract |
| --- | --- |
| GET / | Status and type filters, UUID cursor and limit, and dashboard counts. |
| GET /pending-count | Count of live pending requests visible to organization managers. |
| GET /approvers | Current eligible owners and admins. |
| GET /{id} | Current request, related records, review evidence, exact action version, history, and execution result. |
| POST / | Create an idempotent request from a supported action, resource UUID and type-specific fields. |
| POST /{id}/decision | Idempotent decision with `kind`, expected `version`, and optional reason/assignee. Editing and approving a reminder requires reviewed subject and body. Request changes requires a reason. |

| Request type | Resource and required fields | Effect after approval |
| --- | --- | --- |
| `reminder` and `formal_communication` | Reminder draft ID. The stored tone determines the type. | Queue the reviewed recipient, subject, and body for delivery. |
| `reconciliation` | Bank transaction ID. Use `operation: "confirm"` and a current `suggestionId`, or `operation: "unmatch"` and a reason. | Apply the proposed match or remove the existing match. A bank-created receipt is reversed on unmatch. |
| `payment_reversal` | Payment ID and reason. | Reverse the receipt and restore its allocations. |
| `dispute_escalation` | Unresolved dispute ID and reason. | Move an open case to internal review and audit the escalation. |
| `workflow` | Customer ID and reason. | Pause collection communication for the customer. |

Pending requests may be approved, rejected, cancelled, expired, reassigned, or returned for changes. A returned request may be resubmitted by its requester as a new version. A queued approval may be cancelled or expired before the worker claims it. Decisions use a UUID `Idempotency-Key`. Creating a request returns HTTP 201 and `{ approvalRequestId, status }`. The Payments reversal endpoint returns this payload with HTTP 202. Reconciliation proposal submissions return the same payload with HTTP 200.

Rejection and requesting changes require a reason. Reassignment takes the current organization user ID as `assignee`. Invalid input returns 400, missing sessions return 401, insufficient role or a request assigned to another actor returns 403, and unknown tenant resources return 404. A stale version, expired request, or conflicting idempotent replay returns 409.

The approved state is the durable execution queue. The NestJS worker claims rows using PostgreSQL row locks and moves approved actions through executing to executed or failed. It checks both actors' current roles and validates the approved snapshot against the live tenant records. A request UUID is the stable downstream idempotency key. Database actions commit with their execution outcome. Reminder execution queues the existing BullMQ delivery path and stays executing until delivery is confirmed or fails. An uncertain SMTP result stays executing while an authorized operator reconciles it. Ineligible pending reminders disappear from the pending count immediately, then receive an audited cancellation from the worker.

Managed collection reminders and formal messages enter the center when the agent requests review. Dispute escalation is an internal review action on an unresolved case. The sensitive workflow action supported initially is pausing customer collections. Payment reversal and suggested reconciliation submission route through the center. Manual reconciliation review actions remain available through their existing role-checked endpoints; unmatching a bank entry created by reconciliation requires approval because it reverses a payment.

The immutable versions preserve the exact action payload, and the history records actor, action, version, time and result. New requests expire after 72 hours. The approved metric counts all requests with a recorded approval, including requests with a later failure. Amounts are decimal strings in INR paise. Existing pre-center reminder revisions retain their review and delivery records and can be enrolled in the center when still eligible.
