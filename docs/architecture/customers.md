# Customer API

## Customer 360

Customer 360 extends the existing organization-scoped customer API. Current members can read customer profiles and related financial records. Owners and admins manage customer records, contacts, notes, preferences, imports, and promises. Internal notes, communication details, and collection audit events are restricted to owners and admins. Write requests use the existing trusted-origin check.

| Method and path under `/api/v1/orgs/{orgId}/customers` | Input and response |
| --- | --- |
| GET `/directory` | `q`, `status=active\|archived\|all`, `risk=low\|elevated\|high\|unrated`, `sort=name\|outstanding\|overdue\|last-payment`, `direction=asc\|desc`, and one-based `page`. Returns 25 rows, total count, and current page. |
| GET `/directory.csv` | Same filters and sort. Returns a CSV attachment, up to 5,000 matching rows. Cells that spreadsheet programs could interpret as formulas are escaped. |
| POST `/import` | JSON `{csv}`, up to 200 data rows and 60,000 UTF-8 bytes. The first row names editable customer fields. Validates the entire batch and inserts it atomically. |
| POST `/`, PATCH `/{id}` | Accepts name, companyName, contactPerson, email, phone, gstin, billingAddress, paymentTermsDays, creditLimitPaise, collectionPreference. Optional fields are nullable except collectionPreference, which defaults to email. |
| POST `/{id}/lifecycle` | JSON `{status: "active" or "archived"}`. Reapplying the same status is safe. There is no customer deletion endpoint. Archive preserves history and balances and prevents new invoices and reminder delivery. Existing payments and disputes can still be processed. |
| GET `/{id}/profile` | `tab` and one-based `page`. Returns the customer summary and the requested tab's data. Paginated lists return 20 items and total count. |
| POST `/{id}/contacts`, PATCH or DELETE `/{id}/contacts/{contactId}` | Add, update, or remove a secondary contact. Contact writes use a name with optional email, phone, and role. Secondary contacts never become reminder recipients automatically. |
| POST `/{id}/notes` | Append an internal note with `{body}`. |
| POST `/{id}/promises`, PATCH `/{id}/promises/{promiseId}` | Record `{dueDate, amountPaise, note?}` or record an outcome with `{status: "kept" or "cancelled"}`. Open promises become visibly broken once their date has passed. Marking a promise kept does not record a payment. |

GSTIN validation checks the shape of the 15-character identifier locally. No registration lookup is performed. Tenant duplicates are detected by GSTIN or a matching normalized name and billing email. Shared names or emails remain valid individually. Conflicts return 409. Invalid fields or CSV rows return 400. Missing sessions return 401, permission failures return 403, and records outside the authenticated tenant return 404. Imports ignore calculated and lifecycle columns from a directory export. The import has no client idempotency key. Deduplication protects identical resubmissions with a populated duplicate identifier. [GST registration format](https://cbic-gst.gov.in/gst-registration-rules.html)

Amounts are integer INR paise in decimal strings. Lifetime invoiced includes issued invoices. Collected sums the customer's allocations. Outstanding and overdue use positive issued balances, with overdue due before today in UTC. Customer risk is the highest open invoice score from the existing risk rules. Average delay counts calendar days late, floored at zero, for fully paid invoices. On-time percentage measures the share of those invoices settled by their due dates. Credit utilization divides outstanding balance by the configured credit limit. Missing denominators are unavailable. Payment terms suggest the due date for new invoice drafts and can be overridden. Pausing collections invalidates current reminder approvals. Timeline events use the existing audit store without exposing private audit metadata. The Documents tab lists existing invoice attachments for the selected customer. The profile endpoint returns paginated metadata. Downloads use the existing organization-scoped invoice attachment endpoint and permission checks.

### Verification

Migration `0011_customer_360` applied to a fresh verification database and to the existing local database. A second migration run on the verification database succeeded. Production builds and TypeScript checks passed. The local suite passed 22 Node.js tests and four Python tests. Chrome verified CSV import/download, directory filtering, profile editing, tabs at desktop and mobile widths, and invoice due-date suggestions. The live Groq release demo was skipped. The repository has no configured lint command.

## Existing customer API

Customer records belong to one organization. Invoices reference the composite key `(organization_id, id)`. The legacy list route retains its UUID cursor ordering for invoice customer selection and existing callers.

All routes are under `/api/v1/orgs/{orgId}/customers`. Use UUIDs for organization and customer IDs. Authenticate using the PayFlow session cookie. Any current member can read. Owners and admins can create and edit. Writes require an origin trusted by the backend.

| Method and path | Input | Response |
| --- | --- | --- |
| GET `/` | Optional `limit` of 1–100 (default 25), optional `after` UUID | 200 with `{items, nextCursor}`, ordered by ascending UUID |
| POST `/` | JSON `{name, email?}` | 201 with the new customer |
| GET `/{customerId}` | No body | 200 with the customer |
| PATCH `/{customerId}` | JSON containing at least one of `name` and `email` | 200 with the updated customer |

Each customer contains `id`, `organizationId`, `name`, nullable `email`, `createdAt`, `updatedAt`, and the Customer 360 profile fields. Timestamps use ISO 8601. Names are trimmed and limited to 160 characters. Billing email may be cleared with null and is limited to 254 characters. To read another page, pass the returned `nextCursor` as `after`. A null cursor marks the final page.

Errors use NestJS's JSON error envelope. Reapplying a patch sets the same field values and refreshes the update timestamp.
