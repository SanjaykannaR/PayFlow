# Payments API and ledger

All paths are relative to `/api/v1/orgs/{orgId}/payments`. Current members can read. Owners and admins can write from a trusted origin. Amounts are decimal strings in integer INR paise. Dates use UTC calendar days.

| Endpoint | Contract |
| --- | --- |
| GET / | Returns `{items,nextCursor}`. Filters include `invoiceId`, `customerId`, `q`, `method`, `status`, `from`, and `to`. Sorts are `id` (default), `newest`, `oldest`, `amount_desc`, and `amount_asc`. Use the same filters and sort on cursor requests. |
| GET /dashboard | Net receipts, month-to-date net receipts, available credits, count of partially paid invoices, method breakdown, and twelve monthly net totals. |
| GET /open-invoices | `customerId`, `limit`, and `after` select a page of issued invoices with a positive balance for the allocation form. |
| GET /export | CSV with the directory filters and sort. Narrow filters if the result exceeds 10,000 rows. |
| GET /{id} | Payment metadata, allocations, evidence metadata, and reversal record when applicable. |
| POST /record | `{customerId,receivedOn,amountPaise,method,transactionReference?,allocations}`. Each allocation has `invoiceId` and `amountPaise`. Omit allocations or pass an empty array to record credit. The allocated total may be smaller than the receipt. The existing invoice-only payload remains supported for fully allocated payments. |
| POST /{id}/allocate | `{allocations}` with 1–100 distinct invoices. Applies existing customer credit. |
| POST /{id}/reverse | `{reason}` with 1–500 characters. Returns HTTP 202 with an Approval Center request ID. A different owner or admin must approve the reversal. The worker reverses the entire receipt and restores active allocations. An invoice previously written off reopens for the reversed cash only. Its prior write-off remains in the ledger. |
| GET /{id}/receipt | PDF showing payment, allocations, and current reversal status. |
| POST /{id}/evidence | Multipart `file`. Up to ten PDF, PNG, or JPEG files per payment, each up to 2 MB. Repeated content returns the existing evidence record. |
| GET /{id}/evidence/{evidenceId} | Tenant-private attachment download. |

Record, allocate, and reverse require a UUID `Idempotency-Key`. A matching replay returns the current payment detail for recording and allocation, or the existing approval request for reversal. A different payload for the same operation key conflicts. New directory payments require one of `bank_transfer`, `upi`, `cash`, `cheque`, `gateway`, and `other`. Bank transfer, UPI, cheque, and gateway entries require a transaction reference. Nonblank references are unique within the tenant and method, ignoring case. Reference-free cash or other receipts use the operation key for deduplication.

Payment and allocation rows remain as evidence of the original event. Credit application appends allocation rows. Reversal appends a single actor-attributed correction. Invoice updates and audit events commit in the same transaction. Rows are locked in invoice UUID order. Reports show reversals on the reversal date. Later credit allocation affects invoice history on the allocation date while cash receipts retain the original received date.

Directory allocation statuses are `unallocated`, `partially_allocated`, `allocated`, and `reversed`. The partial payments dashboard counts open invoices with some active cash applied. Credit belongs to a single customer and can pay only that customer's issued invoices. Validation, authentication, access, and missing-resource errors follow existing receivables conventions. Conflicting replays, duplicate references, over-allocation, and incompatible financial states return 409.

When an invoice settles, the same transaction records a cutoff that invalidates existing reminder drafts and approvals. The worker checks the cutoff while holding the invoice lock. Reversal keeps that cutoff, so a previously approved reminder remains ineligible even if the invoice has reopened.

Migration `0014_payments_workspace.sql` derives existing payment customers from their allocations. It backfills the recorded actor from payment audit history where available, preserves the original replay hashes, and classifies legacy payment methods as `other`.
