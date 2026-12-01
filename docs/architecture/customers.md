# Customer API

Customer records belong to one organization. The composite key `(organization_id, id)` is the reference target for future invoices. Multiple customers may share a name or billing email. Customers have no lifecycle transitions in this increment.

All routes are under `/api/v1/orgs/{orgId}/customers`. Use UUIDs for organization and customer IDs. Authenticate using the PayFlow session cookie. Any current member can read. Owners and admins can create and edit. Writes require an origin trusted by the backend.

| Method and path | Input | Response |
| --- | --- | --- |
| GET `/` | Optional `limit` of 1–100 (default 25), optional `after` UUID | 200 with `{items, nextCursor}`, ordered by ascending UUID |
| POST `/` | JSON `{name, email?}` | 201 with the new customer |
| GET `/{customerId}` | No body | 200 with the customer |
| PATCH `/{customerId}` | JSON containing at least one of `name` and `email` | 200 with the updated customer |

Each customer contains `id`, `organizationId`, `name`, nullable `email`, `createdAt`, and `updatedAt`. Timestamps use ISO 8601. Names are trimmed and limited to 160 characters. Billing email may be cleared with null and is limited to 254 characters. To read another page, pass the returned `nextCursor` as `after`. A null cursor marks the final page. This API contains no currency amounts.

Errors use NestJS's JSON error envelope. Invalid UUIDs, pagination, and JSON fields return 400. Missing sessions return 401. Missing membership, insufficient role, or untrusted write origins return 403. A customer absent from the requested tenant returns 404. Creation returns a distinct customer on each successful submission. Reapplying a patch sets the same field values and refreshes the update timestamp.
