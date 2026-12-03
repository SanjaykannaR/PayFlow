# Receivables API

All routes are under `/api/v1/orgs/{orgId}`. Cookie sessions resolve current tenant membership. Members can read. Owners and admins can write from a trusted origin. All identifiers are UUIDs. Calendar dates use `YYYY-MM-DD`; timestamps use ISO 8601 UTC. All INR fields ending in `Paise` are decimal strings.

## Invoices

| Method and path | Input | Success |
| --- | --- | --- |
| GET `/invoices` | Optional `limit` (1–100, default 25) and `after` UUID | 200 with `{items,nextCursor}` ordered by UUID |
| GET `/invoices/{invoiceId}` | — | 200 with the invoice and ordered line items |
| POST `/invoices` | `{customerId, number, dueDate, items}` | 201 with a draft and line items |
| PATCH `/invoices/{invoiceId}` | Same fields as create, replacing the draft | 200 with the revised draft |
| POST `/invoices/{invoiceId}/issue` | — | 200 with the issued invoice |

Each line has a description, whole-unit quantity from 1 to 100,000, and positive `unitPricePaise`. Accept 1–100 lines. Line totals are exact integer products, and the invoice total is their sum. Total is limited to 999,999,999,999,999 paise. Whole quantities and integer prices produce no fractional paise. There is no implicit tax or discount.

An invoice contains `id`, `organizationId`, `customerId`, `number`, `status`, `dueDate`, `totalPaise`, `balancePaise`, `issuedAt`, `createdAt`, and `updatedAt`. A line adds `position` and `totalPaise` to its input fields. Invoice numbers are unique per organization. Drafts can be edited. Issuance freezes the draft and sets the issuance timestamp. Repeating issuance returns the existing issued invoice. Creation is a distinct submission and enforces the unique invoice number.

List items also include `customerName` and `hasActiveDispute` so the invoice register can show customer and status in one request. An open or in-review dispute sets `hasActiveDispute`.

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
