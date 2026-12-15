# Reporting contract and metric definitions

The reporting workspace is available at `/workspace/reports`. It reads authenticated organization records and shares Overview's historical allocation, credit, write-off and dispute calculations. PostgreSQL computes report totals and grouped charts before applying the 25-record page boundary. Export requests contain all matching rows up to 10,000. Larger exports return HTTP 400 and require a narrower selection.

## Endpoints

| Method and path under /api/v1/orgs/:org/reports | Behavior |
| --- | --- |
| GET /:kind | Current metrics, previous metrics, grouped charts, recovery trend, record count, page, definitions and generation timestamp |
| GET /:kind?format=csv | CSV with metric units, formulas and all matching records |
| GET /:kind?format=pdf | Branded PDF with summary, chart, table, period and calculation notes |
| GET /configurations | Up to 100 personal saved configurations with latest generated internal result |
| POST /configurations | Create or replace a personal configuration by name |
| DELETE /configurations/:id | Delete the actor's organization-scoped configuration |

Report kinds are aging, outstanding, overdue, statement, payments, performance, behavior, risk, forecast, disputes, activity and workflows.

Query fields are `from`, `to`, `customer`, `status`, `risk`, `page` and `format`. Dates are inclusive UTC calendar dates, from 1 through 366 days ending by today. Omitted dates default to the latest 30 days. Comparison dates cover the immediately preceding equal-length range. The customer must be a UUID. Status values are open, partial, settled, cancelled and written_off. Risk values are low, medium, high, insufficient and unassessed.

Invoice status is evaluated at closing. Customer risk uses the latest recorded assessment available at closing, so a customer may change category across comparison periods. Live invoice due dates and customer names are used. Backdated corrections can restate financial reports.

Financial amounts are decimal integer strings in INR paise. Ratios and day averages round half up to two decimal places. Zero denominators return null and the workspace displays Unavailable.

## Metric definitions

| Metric | Formula and date basis | Limits |
| --- | --- | --- |
| Total invoiced | Sum gross issued invoice face values with UTC issue date in range | Includes subsequently cancelled invoices, matching Overview. Taxes are included |
| Total collected | Sum signed receipt and reversal cash events in range | Includes unapplied customer cash. With a closing invoice status filter, uses matched allocations by application/reversal date |
| Outstanding | Face value less effective allocations, credits and write-offs at closing | All invoices issued through closing contribute, including those issued before the range. Excludes cancelled closing positions |
| Overdue percentage | 100 × overdue closing balance / outstanding | Overdue starts the day after due date |
| On-time percentage | 100 × fully cash-settled invoices paid by due date / fully cash-settled invoices during range | Latest effective allocation identifies settlement. Excludes partial and credit-only settlements |
| Average delay | Average max(0, cash settlement date − due date) for that settlement cohort | Early settlement contributes zero |
| Days sales outstanding | Closing receivables × inclusive range days / gross invoice sales in range | Credit sales estimate, available only with at least 30 days and positive sales. Seasonality, tax and cancellation effects remain |
| Collection performance | 100 × cumulative effective allocations / face value net of credits for invoices due in range | Due-date cohort, excludes cancelled invoices. This rate can exceed 100 after credits |
| Disputed amount | Sum active claims at closing capped by remaining invoice balances | Legacy claims without an amount cover the remaining balance |
| Recovery trend | Sum allocations applied after due date less their reversals during range, grouped monthly | Measures recovered cash, with no causal attribution to an agent or workflow |
| Statement opening | Outstanding at the day before the range | Receivables exclude unapplied cash credit. Statement rows include signed invoices, receipts, credits, cancellation and write-off events |

The aging report uses current, 1–30, 31–60, 61–90 and 91+ overdue-day buckets. Outstanding and overdue reports show closing positions. Payment behavior lists cash settlements and delay. Collection performance lists the due cohort's cumulative receipts. Disputes show cases created in the range with status at closing. AI and workflow reports show runs created in the range with their latest recorded outcomes and link to the operational source.

## Cash Flow forecast

This report uses the existing Cash Flow expected scenario over 30 days from the report end date. The current projection uses the India business date and the Cash Flow settings, scenario rates, invoice expected dates, historical payment delays, promises and planned obligations. A previous or historical period requires a stored 30-day Cash Flow snapshot for that end date. Missing snapshots produce unavailable metrics. Organization-wide forecast cash balances require all customers, invoice statuses and risk categories.

Expected inflows and outflows sum the daily projection. Closing cash equals confirmed opening cash plus inflows less outflows. An unconfirmed cash balance produces an unavailable closing value. These are projections subject to the Cash Flow assumptions.

## Saved reports and daily generation

POST accepts `{ name, kind, filters, daily }`. Filters contain the same date, customer, status and risk fields. An actor may keep up to 100 named configurations. Saving the same name replaces the definition and resets the generated result. The first scheduled generation is due immediately, followed by one generation every 24 hours. Each generation rolls the saved duration forward to today.

The internal poller uses the repository's existing persisted scheduling pattern. Set `PAYFLOW_REPORT_WORKER=0` to disable it. Row locks with SKIP LOCKED prevent duplicate generation across workers. Result persistence, the next occurrence and the audit event commit together. Transaction failure leaves the occurrence eligible for retry. The latest generated report stores its first 25 records with full totals and charts. Configuration deletion removes its stored result.

Members may read financial reports. Owners and admins may read AI/workflow reports and save or schedule personal configurations. The worker rechecks owner/admin membership before generation. Role revocation disables the schedule. Restricted stored reports are hidden after role revocation. Configuration writes enforce trusted origin, and reads and mutations enforce both organization and actor scope. HTTP 401 indicates no session, 403 insufficient membership or role, 404 a missing personal configuration and 400 invalid inputs or export size.

## Verification

Run `pnpm --filter @payflow/backend test:reports` after building, migrating and starting the backend. Set `PAYFLOW_REPORT_WORKER=0` during tests so worker timing is controlled explicitly. Set `PAYFLOW_TEST_REPORT_BROWSER=1` and `TEST_FRONTEND_URL` to exercise the production workspace at 390 and 1440 pixels. Use `PAYFLOW_TEST_BROWSER_CHANNEL=chrome` for a local Chrome installation.

Tests cover every report kind, fixed paise metrics, cash reversal effects, partial disputed exposure, opening positions, page boundaries, totals independent of pagination, CSV/PDF responses, membership and restricted report roles, concurrent worker generation and schedule disablement after role revocation. CI runs these checks alongside the existing financial suites.

