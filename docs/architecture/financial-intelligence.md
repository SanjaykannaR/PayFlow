# Financial intelligence

The workspace helps a finance operator decide which invoices to chase and how much cash to expect. The dashboard uses this layout.

```text
PayFlow rail    Organization switcher             Settings
               Receivables overview               Open invoices
               Outstanding hero | Overdue | Disputed | Due in 7 days
               Receivables aging           Expected inflows
               Invoices needing attention
```

On narrow screens the rail becomes a compact horizontal navigation, charts stack, and invoice rows wrap without hiding amounts or risk reasons. Synthetic overdue, partial, and disputed balances favor a prominent outstanding total and direct invoice links. Organization administration lives behind a disclosure beside the switcher so the overview can begin near the top of the viewport.

The existing DesignLang reference informs the use of dark ink, layered surfaces and a saturated accent. The PayFlow palette uses navy `#102338`, canvas `#f4f7fb`, white `#ffffff`, teal `#08796a`, mint `#a6f6d5`, and overdue `#a34022`. Workspace screens use the system sans with 14 px labels, 16 px body text, and 28–44 px headings and totals. Amounts use tabular numerals. Brief transitions reveal cards and plot values; reduced-motion users see the final state immediately.

## Analytics API

`GET /api/v1/orgs/{orgId}/analytics/receivables` returns a tenant snapshot for members. It uses the current UTC calendar date and returns that `asOf` date. Amounts are decimal strings of integer INR paise. Draft and fully paid invoices are excluded. An invoice is overdue when its due date precedes `asOf`. Overdue and disputed amounts can overlap. Aging buckets are current, 1–30, 31–60, 61–90, and 91+ days past due. The attention queue shows up to five overdue or actively disputed invoices sorted by descending risk score and balance, then ascending ID.

Invoice risk version `invoice-risk-v1` adds 25 points at 1–30 days overdue, 45 at 31–60, 60 after 60, and 40 for an open or in-review dispute. Cap the sum at 100. Scores of at least 60 are high risk, at least 25 are elevated, and lower scores are low. Each score includes the rules that fired. This score describes the current invoice and carries no probability claim.

Forecast version `receivables-forecast-v1` projects cumulative gross cash inflows through 7, 30, and 60 calendar days, inclusive of today and the horizon date. It assumes full collection of the current undisputed balance on the due date, or seven days from the snapshot date for overdue invoices. Active disputes are excluded from projected inflows and displayed separately. The forecast contains no expense assumptions and uses no fractional paise.
