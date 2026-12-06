# Bank reconciliation

All paths are under `/api/v1/orgs/{orgId}/reconciliation`. Members can read. Owners and admins can inspect, import, and change reconciliation state from a trusted origin. Files use UTF-8 comma-separated CSV with up to 500 rows and a 60 KB limit. Amounts are signed INR rupees in the file and signed integer paise in API responses. Dates use UTC.

| Endpoint | Input and result |
| --- | --- |
| POST /inspect | Multipart `file`. Returns header names for mapping. |
| POST /preview | Multipart `file` and JSON `mapping`. Returns normalized rows, duplicate markers, and record-level errors. |
| POST /imports | Same fields as preview. Commits the entire valid statement or returns 400. An identical file for the same source returns the original import. |
| GET /dashboard | Counts imported, matched, unmatched, suggested, duplicate, and excluded rows. Unreconciled amount is the sum of unmatched canonical credits. |
| GET /transactions | Status and text filters plus UUID cursor and limit. |
| GET /transactions/{id} | Current transaction, live suggestions, and an audit history page. Use `before` for older events. |
| GET /transactions/{id}/targets | Live invoice or payment search with `kind`, `q`, `after`, and `limit`. |
| POST /transactions/{id}/actions | UUID `Idempotency-Key` and action payload. Matching replay is safe. Conflicting changes return 409. |

Mapping requires a stable user-chosen `source` label, a `date` column, and either an `amount` column or separate `credit` and/or `debit` columns. Optional columns are `description` and `reference`. The single-amount layout also accepts a `direction` column (credit/debit or CR/DR). Specify `dateFormat` as `iso`, `dmy`, or `mdy`. Without direction, a positive value is a credit and a negative value or parentheses indicate a debit. The split layout requires one positive value per row. Identical files are deduplicated per source. Row fingerprints scope normalized date, signed amount, and reference (or description when the reference is absent) to that source. Duplicate rows remain visible with a pointer to the canonical transaction. Identical same-day credits without distinguishable references or descriptions are flagged for review as duplicates. Use distinct source labels for distinct bank accounts and avoid account credentials in source labels.

Actions use `kind`: `confirm` with `suggestionId`, `link` with `paymentId`, `allocate` with `allocations` of `{invoiceId,amountPaise}`, `reject` with `suggestionId`, or `unmatch`, `exclude`, `restore`, or `note` with `note`. A match links one existing active receipt of the same amount or creates a receipt and applies the full amount to issued invoices for one customer. Debits can be excluded. Canonical unmatched credits are eligible for confirmation. The same receipt can be linked once. Unmatching a link preserves the existing receipt. Unmatching a receipt created by reconciliation reverses that payment and restores its allocated balances. Notes, rejected suggestions, exclusions, matches, and unmatches are recorded with actor and timestamp.

The `bank-matching-v1` rule gives 30 points for an exact amount or 16 for an eligible partial invoice. An exact payment reference adds 60, an invoice reference adds 50, a customer name adds 23, and date proximity adds 16 within three days or 8 within seven days. Single candidates require 46 points. For a split, the rule considers up to ten identified invoices per customer and exact combinations of two to four invoices. These start at 62 points, with 8 per matching invoice reference and 3 per nearby date. Scores cap at 100. The engine returns up to six live suggestions per credit.

Confirming a suggestion or unmatching a receipt created by reconciliation returns an Approval Center request. A different owner or admin reviews it before execution. The worker rechecks the suggestion and financial state. The audit event retains the rule version, evidence score, reasons, and ledger target of confirmed and rejected suggestions. Database transactions serialize receipt creation and enforce balance, duplicate, and tenant restrictions. Bank descriptions stay inside PayFlow.
