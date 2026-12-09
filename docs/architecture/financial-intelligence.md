# Financial intelligence

## Overview dashboard contract

The existing organization switcher sets the active tenant. The dashboard and its links carry inclusive UTC `from` and `to` dates. The default is the last 30 days, including today. A supplied range must contain 1–366 days and end on or before today. Comparison uses the immediately preceding range of equal length. Stock metrics are measured at each range's closing date; flow metrics count events inside each range.

| KPI | Definition |
| --- | --- |
| Total outstanding | Issued invoice totals less allocated payments received by the closing date, summed only for positive balances. |
| Total overdue | Outstanding balance on invoices due before the closing date. |
| Total collected | Payment transaction amounts received in the range, counted once per payment regardless of allocation count. |
| Disputed amount | Active dispute claims at the close, summed and capped at each invoice's outstanding balance. A legacy claim without a recorded amount holds the full balance. Disputed amounts can overlap overdue. |
| Due within seven days | Outstanding balance due from the closing date through seven days later, inclusive. |
| High-risk customers | Distinct customers whose highest open invoice score at the close is at least 60. The risk distribution covers customers with an open balance. |
| Collection efficiency | Amount received by the close against invoices due within the period, divided by the original issued total of that same invoice cohort. Includes amounts received before the period for those invoices. |
| Average days to payment | Unweighted mean of UTC days from issuance to the last receipt for invoices that became fully paid in the period. Negative intervals from backdated receipts are floored at zero. Partial payments contribute only when the invoice is fully paid. |

Money is serialized in integer INR paise strings. Efficiency uses basis points and payment days use hundredths of a day, rounded half up. An empty denominator yields null. The 7/30/60/90-day forecast excludes disputed balances and uses the existing deterministic full-collection assumptions. Monthly trends use invoice issuance dates and payment receipt dates within the selected range. Pending approvals show the live queue regardless of report range. Recent transactions and collection runs use the selected range. Net cash projections use confirmed cash, planned expenses, and configurable scenarios in the [Cash Flow workspace](cash-flow.md).

| Endpoint | Response |
| --- | --- |
| `GET /api/v1/orgs/{orgId}/analytics/overview?from=&to=` | Period, previous period, both KPI sets, aging, forecast, monthly trends, risk distribution, overdue customers, deadlines, selected-period activity and live approval queue. |
| `GET /api/v1/orgs/{orgId}/analytics/overview/details?from=&to=&view=&page=` | Filtered, 25-row drill-down with total and page number. Views cover the KPI cohorts, aging, forecast, risk, monthly issuance and receipts, and overdue invoices per customer. |
| `GET /api/v1/orgs/{orgId}/analytics/overview.csv?from=&to=` | CSV attachment with the selected and comparison KPI values, aging, forecast, and monthly trends. |
| `POST /api/v1/orgs/{orgId}/analytics/overview/insights` | Owner/admin-only generation. Accepts JSON `{ "from": "YYYY-MM-DD", "to": "YYYY-MM-DD" }` and returns brief suggestions linked to aggregate dashboard metrics. |

All reads require authenticated tenant membership. Approval and AI activity details require the current owner or admin role. Invalid identifiers, date ranges, filter values, or page values return 400; missing sessions return 401; nonmembership returns 403. Reads have no idempotency key and do not change financial records.

Financial insights use the configured FastAPI and Groq service. The backend sends aggregate metrics only and audits each generation attempt and outcome. Identical aggregate inputs reuse the stored result. New attempts are limited to one per tenant per minute. Suggestions are internal text for review. They have no tools, delivery access, or financial mutation capability. Requests can return 409 when there is no qualifying data, 429 while another request is running or cooling down, 502 for a provider failure, or 503 when generation is disabled. The overview includes stored suggestions only when their input signature matches the selected report.

Historical snapshots use issued timestamps, allocation receipt dates, and the last dispute transition before the close. Backdated receipts affect their recorded business date. Customer names come from the current customer directory. Payment drill-downs represent each receipt once and link to an invoice from that receipt when an allocation exists.

### Overview verification

The production builds and TypeScript checks passed. Twenty-one Node.js tests and four Python tests passed. The Playwright coverage in baseline CI exercises date filters, exact payment totals, chart drill-downs, CSV downloads, refresh, and narrow viewports. Local Chrome review covered organization switching and preserved report dates. API tests also covered historical dispute states, tenant and role isolation, insight reuse, and role revocation while the provider is running. The existing live reminder release workflow was excluded from the local suite. No lint command is configured.

The Overview presents the organization switcher, date range, refresh, and CSV export near the top, followed by KPI comparisons, charts, and operations queues. The existing purple workspace palette and tabular amounts carry through to the drill-downs. On mobile, charts stack and financial rows wrap within the viewport. Chart marks and KPI cards are keyboard-accessible links to the records behind their values.

## Existing receivables snapshot API

`GET /api/v1/orgs/{orgId}/analytics/receivables` returns a tenant snapshot for members. It uses the current UTC calendar date and returns that `asOf` date. Amounts are decimal strings of integer INR paise. Draft and fully paid invoices are excluded. An invoice is overdue when its due date precedes `asOf`. Overdue and disputed amounts can overlap. Aging buckets are current, 1–30, 31–60, 61–90, and 91+ days past due. The attention queue shows up to five overdue or actively disputed invoices sorted by descending risk score and balance, then ascending ID.

Invoice risk version `invoice-risk-v1` adds 25 points at 1–30 days overdue, 45 at 31–60, 60 after 60, and 40 for an active dispute. Active stages include Open, Under Review, Awaiting Customer, Negotiation, and Escalated. Cap the sum at 100. Scores of at least 60 are high risk, at least 25 are elevated, and lower scores are low. Each score includes the rules that fired. This score describes the current invoice and carries no probability claim.

Forecast version `receivables-forecast-v1` projects cumulative gross cash inflows through 7, 30, and 60 calendar days, inclusive of today and the horizon date. It assumes full collection of the current undisputed balance on the due date, or seven days from the snapshot date for overdue invoices. Active disputed amounts are shown separately. The forecast contains no expense assumptions and uses no fractional paise.
