# Action Center

The Action Center turns live finance conditions into tenant-scoped tasks. Each task has a stable condition key and an occurrence number. When a condition ends, the worker resolves active tasks automatically. If it returns later, the same task opens as a new occurrence with its earlier history preserved. Completing or dismissing work suppresses it for the current occurrence. Snoozed tasks wake at their scheduled time.

| Category | Condition and record |
| --- | --- |
| Overdue invoice | Issued invoice with a positive balance and a past due date. |
| Upcoming deadline | Issued invoice with a positive balance due today or within seven days. |
| High-risk customer | Latest deterministic assessment is high and the active customer has an outstanding balance. |
| Pending AI approval | Pending, unexpired Approval Center request linked to an agent run or reminder, or an eligible existing reminder. |
| Unmatched bank transaction | Canonical credit awaiting reconciliation or a debit awaiting classification. |
| Broken promise | OPEN payment promise with a past due date. |
| Unresolved dispute | Open or in-review dispute. An invoice payment leaves the case open for its owner to resolve. |
| Potential cash shortage | Seven-day period-end estimate from available cash, net receipts recorded since the snapshot, expected receipts, and planned outflows. Inputs expire after 24 hours. The estimate includes relevant reversals, excludes older backfilled receipts, and uses integer INR paise. |
| Failed automation | Scheduled collection failure, failed approval execution, or a failed, blocked, or uncertain reminder delivery. |

Priority version **action-priority-v1** combines condition severity, overdue duration, amount, current risk and urgency. The lowest two bands are routine and medium. The upper bands are high and critical. The UI shows the policy version and priority reasons. Task urgency and deadlines use Asia/Kolkata.

The score is capped at 100. The bands start at 0 for routine, 35 for medium, 55 for high, and 75 for critical. A past-due task gains 12 points plus one per two overdue days, capped at 22 additional points. Tasks due today gain 14 points and tasks due in one to three days gain eight. Amount bands add 7, 12, or 18 points from ₹1,000, ₹10,000, and ₹1,00,000. Medium and high customer risk add 8 and 16 points. An urgent source flag adds 12. The base points by condition are defined in `action-policy.ts`.

Events from relevant database tables mark a persistent organization refresh row in the same transaction. A worker leases eligible rows using PostgreSQL row locks and also schedules a scan every minute. Explicit read paths can process an already due organization before returning. Scheduling and projection commit together. Source records remain owned by their existing modules.

## Organization API

All routes use `/api/v1/orgs/{orgId}/action-center` and a Better Auth session. Operations use the authenticated member rather than a supplied organization or actor from the body. Owners and admins can access the finance queue and restricted approval and automation tasks. Other members can see general finance tasks and manage their own assignments. Owners and admins assign or reassign teams. Members may claim an unassigned visible item and change the status of their own tasks. Cash planning also requires a manager.

| Endpoint | Contract |
| --- | --- |
| GET / | Dashboard, paginated tasks and members. Filter by `priority`, `category`, `assignee`, `status`, and `due`. A UUID cursor and `limit` paginate the result. |
| GET /open-count | Count of visible, unsnoozed open or in-progress tasks. |
| GET /tasks/{taskId} | Current task, visibility and permitted actions, and most recent history. |
| POST /tasks/{taskId}/actions | Submit `kind` and current `version`, with `assignee` for assign, `until` for snooze, or `reason` for dismiss. A UUID `Idempotency-Key` deduplicates retries. |
| POST /tasks/{taskId}/recommendation | Request a read-only recommendation for an active task. The existing AI service selects from approved advice options. The API validates and saves the result against the same action version. |
| GET /notifications | Recent notifications for the current member and an unread count. |
| POST /notifications/read | Mark the specified notification read for the current member. |
| GET /cash-plan | Current planning inputs, forecast and estimated shortfall. Managers only. |
| POST /cash-plan | Set `cashPaise` and `outflowsPaise` from a current cash snapshot. Managers only. |

Mutations require a trusted origin. Invalid input returns 400. Anonymous and unauthorized requests return 401 or 403. A missing or inaccessible task returns 404. A stale version, nonactionable task or conflicting idempotent retry returns 409. AI recommendations use categorical facts and an allowlist of internal actions. They cannot update a financial record, send a communication, or alter deterministic priority.
