# Cash Flow Intelligence

Cash Flow projects daily closing balances for 7, 30, 60 and 90 days in India Standard Time. It covers the forecast date through the selected horizon date. Organization members can view forecasts and run simulations. Owners and admins can confirm cash, change assumptions, manage expenses and income, save snapshots, or request AI explanations.

## Forecast methodology

- Confirmed opening cash is the organization's available cash at confirmation. Confirming cash also captures the net value of posted movements visible in the same transaction. Current cash equals confirmed cash plus the difference between current and confirmed posted movements. Posted movements include customer receipts, reversals, settled manual income, and settled expenses. Use manual income for sources outside the customer payments ledger.
- Closing cash equals opening cash plus projected inflows less outstanding expenses. The minimum includes opening cash. Every negative daily close is flagged. An unconfirmed balance leaves net cash and shortage figures unavailable.
- Issued invoices contribute up to their undisputed outstanding paise. The disputed portion is shown separately for every active case stage. Legacy disputes without a recorded claim hold the full outstanding balance. Scenario rates apply to the residual after promise allocation and use half-up rounding per invoice. Scenario timing applies the customer's average nonnegative delay on fully cash-settled invoices over the past 365 days, capped at 45 days. Missing history uses the scenario delay from the later of today and the invoice due date.
- Open, unmissed promises are fulfilled against customer receipts recorded since the promise was made with a business date on or after that promise. Receipts are allocated once, to the oldest eligible promises first. Remaining promises are allocated by earliest due date across the same customer's oldest eligible outstanding invoices and capped at their remaining balances. The covered amount is projected on the promise date. Excess promises without underlying invoice balances are omitted. Cancelled, resolved and already missed promises do not add projected inflows.
- An explicit expected invoice payment date sets the date of unpromised amounts until that date passes. A simulation date override sets both parts of the simulated invoice. Planned manual income and expenses use their due dates. Outstanding past-due entries are carried into today's forecast. Settled and cancelled occurrences are omitted from projections.
- Recurrence supports weekly, monthly, quarterly and yearly schedules. Monthly intervals retain the original day and clamp to month-end where necessary. Entries use the same amount per occurrence. Settlement stores the amount and direction at the time of settlement and changes the opening balance through posted movements.
- Conservative, expected and optimistic rates and delays are configurable. Scenario results are planning estimates. Promises, actual settlement dates and the timing of expenses all remain uncertain.
- Simulations may override invoice dates, collection assumptions, and individual expense amounts or add temporary expenses. Simulations persist no cash, expense, override or snapshot records. Saved snapshots contain the selected horizon, assumptions, available cash, daily paths and breakdowns at the time of capture.
- After a Cash Flow balance is confirmed, the Action Center reads seven-day shortage signals from the expected scenario. Existing quick cash plans continue to serve organizations without a Cash Flow balance.

## API

The base path is `/api/v1/orgs/{orgId}/cash-flow`. Money is a decimal string of whole INR paise. All requests use the session cookie. Mutations use the trusted Origin header. Lists use UUID cursors and `limit` from 1 to 100. Unknown records and cross-tenant identifiers return 404. Missing sessions return 401, insufficient roles return 403, and invalid parameters return 400. Stale versions and changed idempotency payloads return 409.

| Request | Purpose |
| --- | --- |
| GET `/` | Forecast, assumptions, candidate collections and upcoming obligations. Supports `days`. |
| GET `/entries` | List expense and manual income plans and recorded occurrence history. |
| POST `/entries` | Create a plan. Requires UUID `Idempotency-Key`. |
| POST `/entries/{id}/edit` | Update the current version of a plan. |
| POST `/entries/{id}/status` | Settle or cancel a dated occurrence. Uses the current plan version and UUID `Idempotency-Key`. |
| POST `/balance` | Confirm available cash. Uses settings version and UUID `Idempotency-Key`. |
| POST `/assumptions` | Save three scenario rates and delays at the current settings version. |
| POST `/expected-date` | Set or clear an expected collection date on an eligible invoice. |
| POST `/simulate` | Calculate a read-only forecast with temporary inputs. |
| GET `/snapshots` and GET `/snapshots/{id}` | List and inspect immutable forecasts. |
| POST `/snapshots` | Save the selected horizon. Requires UUID `Idempotency-Key`. |
| POST `/explain` | Return an advisory explanation and a prioritized subset of eligible overdue invoices. Uses the existing internal AI credentials. |

The AI receives bounded, anonymized forecast metrics and candidate slots. NestJS validates output and attaches invoice identifiers from its own authorized data. It records generation and outcome in the audit trail. The model has no financial write tools.

Run `pnpm --filter @payflow/backend test:cash-flow` against a migrated disposable PostgreSQL database and the running backend. Set `TEST_FRONTEND_URL` and `PAYFLOW_TEST_CASH_BROWSER=1` to include the Chromium workflow. The AI tests use synthetic evidence and a mocked model response.
