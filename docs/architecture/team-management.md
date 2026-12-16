# Organization team management

Team Management is available at /workspace/team-management. Membership is an organization/user relationship. The existing Better Auth session and organization switcher remain the identity entry points. New memberships use one of six roles. Legacy member records retain financial read access.

## Permission policy

All active members can read tenant financial records. Additional capabilities are defined in packages/db/src/permissions.ts and consumed by server authorization and frontend action controls.

| Role | Additional capabilities |
| --- | --- |
| Organization Owner | All capabilities, including appointing or managing other owners |
| Administrator | Customer, invoice, payment, reversal, reconciliation, agent, approval, workflow, reports, settings, team and audit capabilities. Owner appointments and owner membership changes require an owner |
| Finance Manager | Customer, invoice, payment, reversal, reconciliation, agent, approval, workflow, reports and audit |
| Accountant | Customer, invoice, payment recording and allocation, reconciliation and saved reports |
| Collection Executive | Authorized collection agent execution and saved reports |
| Read-only Viewer | Financial reads |

Organization settings, cash opening balance and risk threshold changes require settings permission. Dispute operations use invoice permission. Collection and workflow workers recheck the actor's live capability and suspension status. Approval execution accepts active owners, administrators and finance managers. Human approval requirements continue to bind the exact action.

HTTP request context maps the trusted server route to a capability. TenantAccess performs the live membership and permission check inside the service transaction. It compares the route organization with the service organization before allowing contextual grants. Worker calls supply explicit capabilities and use the same live membership checks. Request bodies cannot supply a role or actor to financial services.

## API contract

All paths below are under /api/v1/orgs/:org/team.

| Method and path | Behavior |
| --- | --- |
| GET /me | Current active membership role, grants, shared role matrix |
| GET /?q=&page=1 | Team dashboard, searched member rows, pending invitations, role distribution |
| POST /invitations | Email, role and optional resend boolean |
| PATCH /members/:id | Assign role and/or suspended boolean |
| DELETE /members/:id | Remove membership and cancel pending invitations addressed to that member |
| DELETE /invitations/:id | Cancel a pending invitation |

Member and invitation rows are paginated in batches of 25. Dashboard totals cover the full organization. Each organization is validated through authenticated membership. Team administration is restricted to active owners and administrators. Missing personal or tenant identifiers produce 404, role failures 403, missing sessions 401, malformed inputs 400 and conflicts protecting the final active owner 409.

Team mutations serialize through a lock on the organization row. Before demotion, suspension or removal of an active owner, the service counts the remaining active owners. A transaction cannot remove the final one. Concurrent actor/target membership lock conflicts return a refresh-and-retry response. The same transaction writes the membership change and audit event.

The legacy public Better Auth add-member, update-member-role, remove-member, leave-organization and cancel-invitation routes reject callers and direct them to the Team API. Invitation issuance uses Better Auth internally after Team API authorization. Its hook independently validates the issuer, assigned role and owner appointment restriction, including legacy profile invitation requests. Organization update hooks reject suspended memberships. Auth organization detail and membership reads reject suspended memberships.

## Invitations and audit

Better Auth creates random UUID invitation secrets, expires them after 48 hours, requires the recipient's verified email and checks pending state on acceptance. Accepted or cancelled invitations cannot be reused. The issuer must still hold active team administration permission at acceptance. Resend uses Better Auth's existing invitation delivery behavior and updates the pending invitation expiry. Revoke marks it cancelled.

Membership changes preserve the user account and memberships in other organizations. Suspension blocks access to financial APIs immediately on the next request and worker dispatch. The organization switcher still lets users select another membership.

Audit events include team.invited, team.invitation_resent, team.invitation_accepted, team.invitation_revoked, team.member_updated and team.member_removed. Team mutations record the authenticated actor, organization, affected identifier and relevant permission state. Invitation delivery remains subject to the configured SMTP transport and its existing error behavior.

## AI system design applicability

The workload is deterministic organization authorization around existing AI workflows, suitable for the current modular monolith. AI provider execution contracts are governed by the existing AI service.

| Category | Status and rationale |
| --- | --- |
| Rate limiting | Existing authentication and collection admission rules apply. This module adds bounded directory pagination |
| Retry and fault tolerance | Transactional member changes, owner conflict responses and explicit invitation resend. SMTP delivery follows the identity transport |
| Caching | Live membership is checked for each financial request and worker dispatch |
| Asynchronous processing | Existing collection, workflow and approval workers revalidate capabilities and suspension |
| Token/context/cost | Not applicable to team administration because it performs deterministic authorization without model generation |
| Observability | Tenant and actor audit events record permission changes |
| Security/isolation | Central capabilities, scoped identifiers, trusted origins, current membership and owner protection |
| Idempotency/state | Membership updates set an explicit role/status. Invitations use pending/accepted/cancelled state. Team writes serialize per organization |
| Evaluation/testing | Role policy tests, authenticated tenant tests, suspension, invitations, concurrent owner changes and browser layouts |
| Scalability | PostgreSQL membership uniqueness and organization-scoped reads, bounded pages and transaction locks. High-volume deployment load testing remains a release check |

## Verification

Run pnpm db:migrate, pnpm build, pnpm typecheck and pnpm --filter @payflow/backend test:team with local services and backend running. Enable PAYFLOW_TEST_TEAM_BROWSER=1 and TEST_FRONTEND_URL for mobile and desktop checks. CI includes the team tests. Production mail delivery and high-volume load testing remain release checks.
