# Reports and analytics

GET `/api/v1/orgs/:org/reports/:kind` accepts inclusive UTC dates `from` and `to` (1–366 days), optional customer UUID, closing invoice status and customer risk category, and a one-based page. It returns current and preceding equal-length period metrics, grouped chart data and 25 drill-down records. Supply format=csv or pdf for an export. Monetary fields use integer INR paise. Missing denominators produce null. Report definitions are supplied alongside metrics.

Organization membership is checked inside the read transaction. AI collection and workflow reports require owner or admin. Personal configurations and daily internal report summaries are scoped to the organization and actor. Workers recheck membership before generating. No report is emailed. Forecasts use the Cash Flow expected scenario and its India business date. Historical forecasts require a saved 30-day projection for that date.

The complete endpoint, scheduling, calculation and verification contract is in [Reporting contract](reports-contract.md).
