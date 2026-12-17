# Deployment readiness

## Verified deployment assets

- GitHub Actions workflow `.github/workflows/ci.yml` builds and type-checks the TypeScript workspaces, runs the AI Python suite, applies PostgreSQL migrations twice to check replay safety, starts PostgreSQL, Redis and Mailpit, and runs the API and optional Playwright integration suites.
- The repository has a local `compose.yaml` for PostgreSQL, Redis, and Mailpit.
- The frontend and backend expose local startup commands in the [local development runbook](local-development.md). FastAPI is started separately.
- `.env.example` contains placeholders and local-only values. Never use those example values as production credentials.

## Production blockers

There is no production deployment workflow, hosting project, public DNS/TLS configuration, managed PostgreSQL or Redis target, provider SMTP account, managed secret store binding, or backup/restore runbook in this repository. No production URL was tested. No performance, availability, disaster-recovery, penetration-test, or live-accountant acceptance evidence is available. The local service binds to loopback by default and requires a deliberately configured deployment ingress before it can be externally reachable.

Before a production pilot, an operator must select and document the hosting target, network boundaries, TLS termination, production environment variables and key rotation, database backup and restore tests, queue persistence/recovery, email sender/domain controls, rate limits and spending caps, log/metric alerts, retention settings, and an incident/rollback procedure. Verify each item in the chosen environment. Do not mark a deployment successful from a local CI run.

## Contest sandbox

For the hosted zero-cost demo, use the [free deployment and Stripe sandbox runbook](free-contest-deployment.md).

Use the isolated demo reset script and Mailpit described in [the demo script](../contest/demo-script.md). The demo is for synthetic data and local testing. `REMINDER_SANDBOX_ONLY=1` rejects non-synthetic recipients for collection email delivery. Do not point it at real customer records or production email.
