# AI Collection workspace

The workspace uses organization-scoped APIs under `/api/v1/orgs/{orgId}`. Owners and admins can inspect the dashboard and all six tabs, run the agent, schedule a draft-only follow-up, and review and approve the exact reminder revision. All mutations require a trusted origin.

| Endpoint | Contract |
| --- | --- |
| GET /collection-workspace | Dashboard and paginated `tab`. Tabs are `queue`, `drafts`, `scheduled`, `communications`, `promises`, and `activity`. |
| POST /collection-runs | Existing idempotent invoice execution. Optional `language` accepts `en` or `ta`. |
| PUT /collection-workspace/follow-ups/{invoiceId} | Save or reschedule `{scheduledOn, language}`, using UTC dates. |
| POST /collection-workspace/follow-ups/{invoiceId}/cancel | Cancel a pending follow-up. |
| GET /collection-runs/{runId}/history | Tool access, review requests, execution and delivery events, and provider-reported token counts when available. |

The NestJS scheduler claims persisted due follow-ups with row locks and checks the scheduling operator's current role. Each claim reserves a capability-bound run before calling FastAPI. Recoverable upstream failures retry after one and five minutes, with three attempts in total. Failed or interrupted calls are reconciled against persisted drafts before retrying. A successful scheduled run prepares a draft and approval request.

The MCP run capability is scoped to one invoice and customer. It permits bounded invoice and overdue context, payment history, deterministic risk, communication outcomes, promises, draft creation, and an approval request. Tools infer all resource identifiers from the capability. Each call rechecks current organization membership and validates its arguments. A disputed invoice produces an internal human-review request. Approval requests never carry an approval grant.

CrewAI selects a structured drafting plan using qualitative and aggregate evidence. NestJS renders the English or Tamil template with the authorized customer's name, invoice, due date, and exact balance. The policy uses friendly wording before the due date, polite wording for recent overdue invoices, firm wording for repeated late payments, and formal wording from 31 overdue days onward. The recommended follow-up date is advisory. Agent outputs cannot select the recipient, change financial facts, approve, or send.

Managed drafts enter the Approval Center and bind to the balance used in the reminder. A human reviews the exact recipient and draft version. Approval queues the action, and the execution worker and delivery worker recheck the balance, recipient, dispute, status, and collection preference. Repeated recent drafts and communication are limited. Delivery serializes sends per customer and allows a new attempt only after the rolling 72-hour communication window when an earlier email was sent or remains ambiguous. SMTP sandbox mode accepts synthetic recipients only. Collection performance reports deliveries and payments allocated after recent reminders without attributing causality.
