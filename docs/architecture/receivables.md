# Receivables API

## Enterprise invoice contract

Tenant members can read invoice records, PDF previews, and documents. Owners and admins can change drafts, issue invoices, record adjustments, upload documents, import batches, configure recurring drafts, and verify extracted data. Existing trusted-origin checks apply to writes. The following paths extend `/api/v1/orgs/{orgId}/invoices`.

| Operation | Contract |
| --- | --- |
| `GET /` and `GET /{id}` | Include actual allocated receipts, GST, due and dispute state, days overdue, and current invoice risk. The list accepts `q` for invoice number or customer, `status` for document status, `partially_paid`, `paid`, `overdue`, or `disputed`, and `sort` for `newest`, `due`, or `balance`. Keep the same filters and sort when following the UUID cursor. Detail adds line items, credit notes, and document metadata. |
| `POST /`, `PATCH /{id}`, `POST /{id}/issue` | Create or replace draft fields. Omit the number for an organization-scoped sequence. Explicit numbers are checked case-insensitively. Due dates can override customer terms. Drafts can be issued once. |
| `POST /{id}/close` | Accepts `{status,reason}`. Cancel an unissued or unadjusted unpaid invoice, or write off the remaining balance of an issued invoice. An active dispute blocks closure. |
| `POST /{id}/credit-notes` | Accepts `{amountPaise,taxPaise,reason}` and an Idempotency-Key UUID. Applied credit cannot exceed the remaining balance or either remaining tax/base component. |
| `GET /{id}/activity` | Returns invoice and related payment, credit, dispute, attachment, and authorized communication audit data. |
| `GET /{id}/pdf` | Returns the generated PDF. Pass `download=1` for an attachment. |
| `POST /import` | Accepts `{csv}` with one row per line item, grouped by `invoiceKey`. Creates up to 100 draft lines in one transaction. Repeating an imported key with identical normalized invoice data returns a duplicate conflict, including for auto-numbered drafts. An invoice needs a due date, explicit payment terms, or saved customer terms. |
| `POST /with-document` | Creates a draft and attaches its first document in one transaction. Accepts multipart `file` and a JSON `draft` field. |
| `POST /{id}/documents`, `GET /{id}/documents/{documentId}` | Upload or download a PDF, PNG or JPEG. Files are private to the tenant. |
| `POST /extract`, `POST /verified-extraction` | Extraction accepts multipart `file` and `consent=true`. The response contains suggestions and a proof bound to the source, tenant, and actor. Verified save accepts the original multipart `file` and JSON `review` with `proof`, reviewed `invoice`, and `approved: true`. Saving creates a draft only. |
| `GET /{id}/recurrence`, `PUT /{id}/recurrence` | Read and configure monthly, quarterly, or annual recurrence from an issued invoice. The worker creates drafts and never issues, delivers, or collects them automatically. |

Actual lifecycle values are draft, issued, cancelled, and written off. Unpaid, partially paid, paid, and overdue flags and active disputes are independent. Payment totals come from allocations. Credits and write-offs reduce open balances without increasing receipts. Historical analytics retain actual issue and payment events and apply credits and closure events by their UTC date. All money uses integer INR paise strings.

Lines have positive integer quantities and unit prices, optional fixed discounts in paise, and a configured GST rate in basis points. Taxable base equals quantity times unit price less discount. Round combined tax half up at the line, then split intra-state tax equally with any odd paise assigned to the state or territory component. Inter-state tax is recorded as IGST. Rates and supply treatment are entered by the operator. PayFlow does not determine tax applicability, register e-invoices, or remit tax. [CBIC invoice and credit note rules](https://cbic-gst.gov.in/gst-invoice-rules.html)

Validation returns 400, authentication or role failures return 401 or 403, invisible records return 404, duplicate or incompatible transitions return 409, and unavailable extraction returns 503. Stable note idempotency keys reject changed payloads. Recurring runs advance the persisted schedule transactionally with draft creation, and retry safely across workers. Upload limits and provider configuration are documented in the runbook.

All routes are under `/api/v1/orgs/{orgId}`. Cookie sessions resolve current tenant membership. Members can read. Owners and admins can write from a trusted origin. All identifiers are UUIDs. Calendar dates use `YYYY-MM-DD`; timestamps use ISO 8601 UTC. All INR fields ending in `Paise` are decimal strings.

Invoice directory responses are `{items,nextCursor}` with a default page size of 25 and a maximum of 100. Draft input accepts `customerId`, `items`, `number`, `dueDate`, `paymentTermsDays`, `gstMode`, `notes`, `sellerGstin`, `sellerAddress`, and `placeOfSupply`. Quantity ranges from 1 to 100,000 and the invoice total is limited to 999,999,999,999,999 paise. Each invoice accepts 1 to 100 lines. If only terms are supplied, the due date is calculated from the UTC draft date or the recurring occurrence. Issuance freezes the invoice and its billing parties. Repeat issuance returns the existing issued invoice.

## Payments

| Method and path | Input | Success |
| --- | --- | --- |
| GET `/payments` | Optional `invoiceId`, `limit`, and `after` | 200 with `{items,nextCursor}` |
| GET `/payments/{paymentId}` | — | 200 with payment and allocations |
| POST `/payments/record` | `Idempotency-Key` UUID header and `{receivedOn, amountPaise, allocations}` | 201 with payment and allocations, including successful replays |

An allocation has `invoiceId` and positive `amountPaise`. Supply 1–100 distinct invoice IDs. The allocations must sum to the payment amount. An issued invoice can receive a partial allocation up to its remaining balance. A payment can cover multiple invoices for the same customer. Drafts, mixed-customer allocations, and overpayments return 409. Payment records are immutable. Responses contain `id`, `organizationId`, `receivedOn`, `amountPaise`, and `createdAt`. Detail and recording also return `allocations`.

The idempotency key is scoped to the organization. Retries with the same payload return the same payment. A changed payload returns 409. Allocation ordering does not affect replay. A transaction locks invoice rows in UUID order, applies all allocations, and writes the audit event together.

## Disputes

| Method and path | Input | Success |
| --- | --- | --- |
| GET `/disputes` | Optional `invoiceId`, `limit`, and `after` | 200 with `{items,nextCursor}` |
| GET `/disputes/{disputeId}` | — | 200 with the dispute and ordered history |
| POST `/disputes` | `{invoiceId, reason}` | 201 with the open dispute and initial history |
| POST `/disputes/{disputeId}/transition` | `{status, note}` | 200 with the updated dispute and history |

Open a dispute for an issued invoice with a positive balance. One active dispute is allowed per invoice. Open disputes can move to `in_review` or `rejected`. In-review disputes can move to `resolved` or `rejected`. Both terminal states are final. Repeated and invalid transitions return 409. A new dispute may be filed after the previous one closes if money remains outstanding. Disputes preserve the receivable balance, and actual payments can still be recorded.

The dispute includes its tenant, invoice, reason, status, and creation and update timestamps. History includes sequence, actor ID, previous and next status, note, and timestamp. Reasons and notes are trimmed and limited to 1,000 characters. The audit event stores status and resource identifiers.

## Errors

NestJS returns a JSON error envelope. Invalid inputs return 400, missing sessions 401, missing permissions 403, tenant-scoped missing resources 404, and duplicate numbers or conflicting transitions 409.
