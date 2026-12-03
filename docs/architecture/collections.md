# Collections contract

NestJS owns tenant authorization, reminder state, and delivery. The Python service receives a short-lived capability scoped to one persisted run and uses it to call the MCP tools. NestJS derives the tenant, actor, and invoice from the run. It checks the capability and the actor's current owner or admin membership on every call. Pass the capability through transport credentials and keep it out of prompts and logs.

## MCP tools

The backend serves these tools at `POST /api/v1/internal/collections/mcp` using stateless MCP 2025-06-18 over HTTP. Requests carry the run capability in the `Authorization: Bearer` header. NestJS stores only its SHA-256 hash. The capability expires after five minutes or when the run finishes. Browser-origin requests are rejected.

The internal FastAPI route `POST /internal/collections/draft` takes the same bearer capability and uses the configured MCP endpoint to fetch the context and save the draft. CrewAI uses Groq for draft text. It sends balance and due date to the model and substitutes invoice and customer identifiers locally. Configure `GROQ_API_KEY` in the service environment and use synthetic invoices for the demo.

| Tool | Arguments | Result |
| --- | --- | --- |
| `get_receivables_context` | `{}` | Invoice number, customer display name, due date, outstanding balance in integer paise as a decimal string, and eligibility status |
| `save_reminder_draft` | `{subject, body}` | Draft UUID and revision number |

Reject unknown arguments. Trim the subject and body. Require 1–200 characters for the single-line subject and 1–4,000 characters for the plain-text body. NestJS resolves the recipient from the tenant-owned customer record. Drafting requires an issued invoice with a positive balance, no open or in-review dispute, and a valid recipient email. Recheck these conditions at draft creation. Scope draft creation to one draft per run. An identical retry returns the existing draft and a changed payload returns a conflict.

## Organization API

Routes are relative to `/api/v1/orgs/{orgId}`. Require an owner or admin session and enforce the trusted-origin check for mutations. All identifiers are UUIDs. List results use `{items,nextCursor}` with `limit` (1–100, default 25) and `after` UUID, ordered by draft UUID.

| Method and path | Input | Success |
| --- | --- | --- |
| POST `/collection-runs` | `{invoiceId}` and UUID `Idempotency-Key` | 202 with `{runId}` |
| GET `/collection-runs` | Optional `invoiceId`, `limit`, and `after` | 200 with `{items,nextCursor}` and run state |
| GET `/collection-runs/{runId}` | No body | 200 with `{runId,invoiceId,draftId,status}` |
| GET `/collection-runs/{runId}/history` | Optional `limit` and `after` | 200 with paginated redacted run, tool, approval, and delivery events |
| GET `/reminder-drafts` | Optional `invoiceId`, `limit`, and `after` | 200 with drafts |
| GET `/reminder-drafts/{draftId}` | No body | 200 with `{id,invoiceId,runId,revision,recipient,subject,body,status}` |
| PATCH `/reminder-drafts/{draftId}` | `{revision,subject,body}` | 200 with the revised draft |
| POST `/reminder-drafts/{draftId}/approve` | `{revision}` | 200 with `{approvalId,revision}` |
| POST `/reminder-drafts/{draftId}/send` | `{approvalId}` and UUID `Idempotency-Key` | 202 with `{deliveryId}` |
| GET `/reminder-deliveries/{deliveryId}` | No body | 200 with `{deliveryId,status,messageId,updatedAt}` |
| POST `/reminder-deliveries/{deliveryId}/reconcile` | `{result,evidence}` with `delivered` or `not_delivered` and a 1–120 character provider reference | 200 with `{deliveryId,status}` |

Use the existing JSON error envelope. Invalid arguments return 400, missing credentials 401, insufficient permissions 403, tenant-scoped missing resources 404, and stale revisions, ineligible invoices, or conflicting idempotent requests 409.

Run submission reserves the key before calling the FastAPI service at `COLLECTIONS_AI_URL`. The initial request waits up to 90 seconds for the drafting call. A replay with the same actor and invoice returns the existing run immediately. Use the status endpoint to check `running`, `drafted`, or `failed`. A persisted draft takes precedence over a lost upstream response. A run interrupted before completion expires after five minutes and a new attempt requires a new idempotency key.

## State and delivery

- Persist revisions and approvals with tenant-scoped foreign keys. An approval binds the tenant, revision, exact recipient, subject, body, and human approver. Editing an unqueued draft creates a new revision and invalidates its approval. Recipient changes also require a new approval.
- In the invoice workspace, owners and admins can review the recipient and content, edit a draft, and approve its saved revision. A billing email change invalidates the current approval even if the customer later reverts to the previous address. Save a new revision to bind the current email before approving again. Approval also checks that an issued invoice still has a balance and has no active dispute.
- Scope idempotency keys to the tenant and operation. Persist a unique delivery record per approved revision. Persist the intent before enqueueing so the queue handoff can be retried using the delivery UUID as a stable job ID.
- Delivery states are `queued`, `sending`, `sent`, `failed`, `blocked`, and `uncertain`. Before dispatch, verify the persisted sending actor still has an owner or admin role, the approval matches the current revision and recipient, and the invoice remains eligible. A failed check moves the delivery to `blocked`.
- Reuse the delivery UUID as the provider idempotency key where supported. After an ambiguous outcome, mark delivery `uncertain` and reconcile with the provider before retrying. Without reconciliation evidence, hold the delivery for review.
- SMTP uses a stable Message-ID for provider lookup. It does not offer an idempotency guarantee. The database holds the queue intent and permits one SMTP attempt per approval. A negative SMTP reply marks the attempt failed. A connection loss or interrupted worker marks it uncertain and holds it for reconciliation. An operator confirms the outcome with a provider evidence reference. Sending again after confirmed non-delivery requires an edited, newly approved revision.
- Persist AI runs, tool outcomes, draft revisions, approvals, delivery attempts, and audit events with tenant and actor identifiers. Keep capability credentials, message content, and recipient addresses out of audit metadata. Restrict access to stored drafts through the same tenant and role checks.
