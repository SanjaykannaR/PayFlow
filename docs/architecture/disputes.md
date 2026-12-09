# Payment Dispute Management

The Disputes workspace uses the existing invoice case records. One active case per invoice prevents overlapping claims. A case can cover part of the invoice balance. Money uses whole INR paise strings. Reports cap active exposure at current outstanding cash. The original claim remains visible even after payments reduce the balance.

Open, Under Review, Awaiting Customer, Negotiation, and Escalated all pause ordinary invoice reminders. The hold stays at invoice level because existing reminder messages ask for the full outstanding invoice balance. Forecasts continue to include the undisputed portion. A separately approved case-specific draft can be used for manual correspondence. Approval binds the exact draft and current billing address, case version, and invoice balance. The dispute flow records authorized resolution terms. Actual receipts, credits, and write-offs use the existing ledger workflows.

Members can read tenant cases and documents. An assigned member can upload evidence and log case activity. Owners and admins can open cases, assign members, change priority, move cases between statuses, approve correspondence, and record resolutions. Older rejected cases remain readable as closed outcomes. Cash, risk, dashboards, and workflow event processing use the same active status set.

## API

Routes use the base `/api/v1/orgs/{orgId}/disputes`. All requests require a session. Writes require the trusted Origin. Invalid inputs return 400, missing sessions 401, insufficient access 403, unavailable tenant records 404, and conflicting versions or transitions 409.

| Route | Contract |
| --- | --- |
| GET `/` | Paginated case list with an optional invoice filter. |
| GET `/dashboard` | Active exposure, priority, awaiting-response, resolved and average resolution metrics with case filters and pagination. |
| POST `/` | Open a case with invoice, reason, optional disputed paise, category, priority and assignee. |
| GET `/{id}` | Case, invoice, members, evidence, contacts timeline, resolution and status history. |
| POST `/{id}/assign` | Update assignee and priority at the supplied version. |
| POST `/{id}/transition` | Change to a valid target status with a note and optional version for legacy clients. Resolving records an outcome and optional negotiated terms. |
| POST `/{id}/activity` | Append internal notes or communication records. |
| POST `/{id}/drafts` | Save a professional correspondence draft for review. |
| POST `/{id}/drafts/{draftId}/approve` | Owner/admin approves the exact stored payload at the current case version. |
| POST `/{id}/evidence` | Upload one PDF, PNG or JPEG, up to 2 MB, with category and optional factual annotation. |
| GET `/{id}/evidence/{documentId}` | Download protected content as an attachment. |
| POST `/{id}/assistant` | Generate grounded evidence selections, correspondence wording and review steps. Returns 409 if the case version, invoice balance, or evidence used for the brief changes during generation. |

Case uploads are held in private PostgreSQL storage with tenant-scoped foreign keys, validated file signatures, safe download names, size limits, and content-hash deduplication. AI receives structured category and evidence signals without raw attachments, contact details, or case notes. PayFlow renders grounded results from authorized records and known correspondence templates. The escalation page is maintained independently of the model and links to the current [India Code consolidation](https://indiacode.gov.in/server/api/core/bitstreams/0a6e666f-ea51-4b64-b92c-74fae64c80b7/content), the [Ministry's ODR guidance](https://ramp.msme.gov.in/ramp/RAMP-initiative/mse-odr/mse-odr-scheme), and the [official ODR portal](https://odr.msme.gov.in/).

Run `pnpm --filter @payflow/backend test:disputes` against a migrated disposable database and a running backend. Set `TEST_FRONTEND_URL` and `PAYFLOW_TEST_DISPUTES_BROWSER=1` for Chromium coverage.
