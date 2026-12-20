# Identity and organization API

Better Auth owns sessions and organization membership. Its organization model maps directly to the existing `payflow.organizations` UUID so future financial records can use the same tenant key. A session’s active organization is a UI preference. Organization requests must resolve current membership and role permissions for the requested organization.

All routes below use the `/api/auth/organization` prefix and require a Better Auth session cookie. Writes use JSON. Owner, admin, and member are the built-in roles. Members can view their organizations. Owners and admins can manage ordinary memberships and invitations within their organization. Owner permissions govern ownership changes. Organization deletion is disabled pending a tenant data lifecycle policy.

| Method and route | Request | Success |
| --- | --- | --- |
| POST `/create` | `name` and globally unique `slug` | Organization with its UUID and owner membership |
| GET `/list` | No parameters | Array of the caller’s organizations |
| GET `/get-full-organization` | `organizationId` query parameter | Organization, members, and permitted invitation details |
| POST `/set-active` | `organizationId` as UUID or null | Selected organization or a cleared selection |
| POST `/update` | `organizationId` and `data` containing fields to edit | Updated organization |
| POST `/invite-member` | `organizationId`, `email`, and `role` | Pending invitation with an expiration date |
| POST `/accept-invitation` | `invitationId` | Accepted invitation and new membership for the verified recipient |

Names are trimmed and limited to 160 characters. Slugs use lowercase alphanumeric segments separated by hyphens and are limited to 120 characters. Better Auth returns JSON errors for invalid input, absent sessions, and denied permissions. Creation is guarded by a unique slug. The organization list is currently unpaginated. These routes carry no currency amounts.

Registration sends a verification link. A signed-in user can request another from the workspace or invitation screen. Owners and admins can invite members from the workspace. The SMTP message links to the frontend, where the invitee signs in and accepts after verifying the email address that matches the invitation. Invitations expire after 48 hours. If SMTP fails after an invitation is saved, the invite form can resend the pending invitation using Better Auth's `resend` option.

When the first tenant job processor is implemented, it must resolve the persisted actor's current role using both the tenant and user IDs at execution, and deny the job if membership or permission has been revoked.

## Google sign-in configuration

PayFlow enables Google only when the backend receives both `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Register a Google Web application with the exact callback `FRONTEND_ORIGIN/api/auth/callback/google`. The Render callback is `https://payflow-contest-web.onrender.com/api/auth/callback/google`. Enter secrets in the backend service environment and deploy the backend and frontend. Apple remains disabled.

Existing users sign in with their password and use **Sign-in methods** in the workspace account menu to connect a Google account with a matching email. Better Auth disables implicit linking. In closed-signup environments Google cannot register new users. Organization membership and invited-email verification still apply. The synthetic demo accounts continue to use their existing passwords.

CI uses disposable OAuth configuration to verify the authorization redirect through Next.js and the protected connection endpoint. Real consent and callback completion require registered Google credentials and an authorized test account.
