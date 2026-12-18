# PayFlow AI free contest deployment and payment demo

This runbook covers a synthetic contest demo on Render Free, Neon Free, and Groq Free. Keep each service on its free plan without enabling billing, adding a payment method, or starting a paid trial. Stripe Sandbox is for simulated customer payments and cannot fund Render or bypass a provider's account requirements.

## 1. Prepare a deployment branch

1. Create a deployment branch from a green `main`. Use Node.js 24, the repository's pinned pnpm version, and Python 3.12 with the checked-in `uv.lock`.
2. The Render Blueprint in `render.yaml` configures three free web services. The hosted API reads `PORT` and binds to `API_HOST=0.0.0.0`. Local runs default to `API_PORT` or port 3001 on loopback. [Render port configuration](https://render.com/docs/web-services#port-binding)
3. Set `PAYFLOW_DISABLE_SIGNUP=1` on the hosted web and API. This hides account creation and disables public email sign-up and organization creation on the API. Leave this flag unset on the local seeding API.
4. Set `PAYFLOW_HOSTED_DEMO_SEED=1` and supply distinct generated `DEMO_OWNER_PASSWORD` and `DEMO_VIEWER_PASSWORD` values for the loopback seed against Neon. Share only the viewer credential in judging materials. Run build, typecheck, and hosted CI before selecting the deployment revision.

## 2. Create the free services

1. Create a dedicated **Neon Free** project for synthetic data. Keep the SSL setting from Neon's connection string and save the direct connection string in your local process environment as `DATABASE_URL`. From the repository root, run `pnpm install --frozen-lockfile`, then `pnpm db:migrate`. Repeat `pnpm db:migrate` to confirm replay succeeds. Use this database only for PayFlow's contest demo. [Neon Free plan](https://neon.com/pricing)
2. In Render, create three **Free web services** from the same verified revision. Use the repository root as the working directory for all three so workspace dependencies and lockfiles resolve. Pick one region close to the database where available. Note each generated `onrender.com` origin before setting environment variables. A custom domain is optional. [Render Free plans](https://render.com/docs/free)

| Service | Build command | Start command | Health path |
| --- | --- | --- | --- |
| Backend, Node.js 24 | `corepack pnpm install --frozen-lockfile && corepack pnpm --filter @payflow/backend... build` | `corepack pnpm --filter @payflow/backend start` | `/api/v1/health` |
| Frontend, Node.js 24 | `corepack pnpm install --frozen-lockfile && corepack pnpm --filter @payflow/frontend... build` | `corepack pnpm --filter @payflow/frontend start --hostname 0.0.0.0 --port "$PORT"` | `/` |
| AI, Python 3.12 | `python -m pip install uv && uv sync --locked --project services/ai` | `uv run --locked --project services/ai uvicorn payflow_ai.main:app --app-dir services/ai/src --host 0.0.0.0 --port "$PORT"` | `/health` |

Call `corepack pnpm` directly to use the workspace's pinned pnpm version. `corepack enable` attempts to install shims next to the runtime binary, which fails with `EROFS` on Render's read-only `/usr/bin`. Pin the Python 3.12 runtime in the AI service settings. [Corepack read-only filesystem guidance](https://github.com/nodejs/corepack#corepack-enable--name)

### Environment variables

In the table, `FRONTEND`, `BACKEND`, and `AI` stand for the complete HTTPS origins of the three Render services, without trailing paths.

| Service | Required configuration |
| --- | --- |
| Backend | `DATABASE_URL` from the demo Neon database, a unique `BETTER_AUTH_SECRET` of at least 32 characters, `BETTER_AUTH_URL=BACKEND`, `FRONTEND_ORIGIN=FRONTEND`, `COLLECTIONS_AI_URL=AI`, and the host binding and registration settings added on the deployment branch. |
| Frontend | `BETTER_AUTH_URL=BACKEND` at build time and runtime. Rebuild the frontend if the backend origin changes so the Next.js rewrites update. Enable the hosted signup UI setting. |
| AI | `COLLECTIONS_MCP_URL=BACKEND/api/v1/internal/collections/mcp`, a server-only `GROQ_API_KEY` from a Free project, and `GROQ_MODEL=openai/gpt-oss-20b` if available on that account. Check the account's actual free quotas before the demo. [Groq quotas](https://console.groq.com/docs/rate-limits) |
| Backend and AI | Set matching `OVERVIEW_INSIGHTS_SECRET` and `RISK_INSIGHTS_SECRET` on both services. Generate a different value for each variable and keep them separate from the Better Auth secret. Only configure `INVOICE_EXTRACTION_SECRET` if invoice extraction is part of the demo. |

Leave `REDIS_URL` and `SMTP_URL` unset on Render. Set `PAYFLOW_DISABLE_IDENTITY_EMAIL=1` and `PAYFLOW_DISABLE_REMINDER_DELIVERY=1` on the API. The API can then start without SMTP, reject email delivery, and still generate reminder drafts for review. Set `REMINDER_SANDBOX_ONLY=1` and set `PAYFLOW_REPORT_WORKER`, `PAYFLOW_RISK_SCHEDULER`, `PAYFLOW_COLLECTION_SCHEDULER`, `PAYFLOW_APPROVAL_WORKER`, `PAYFLOW_ACTION_WORKER`, and `PAYFLOW_WORKFLOW_WORKER` to `0` for the hosted walkthrough. Scheduled work and SMTP delivery can be shown in the [local Mailpit demo](../contest/demo-script.md). Render Free blocks the standard SMTP ports. [Render outbound SMTP restrictions](https://render.com/docs/outbound-connections)

### Seed, deploy, and verify

1. Seed the same Neon database via a temporary **loopback** API. In a new PowerShell session, set `DATABASE_URL` to the isolated Neon connection string, `BETTER_AUTH_URL` to the temporary local API origin, `API_PORT` to its matching port, and `BETTER_AUTH_SECRET` to a temporary local value. Keep local signup enabled and set both email-disable flags. Make sure the seeding API does not load Redis credentials from an existing `.env`. Build and start the API, then run `pnpm --filter @payflow/backend seed:receivables` using the separate account passwords added on the deployment branch. Stop the temporary API afterward. Never seed an existing financial database.
2. Deploy the backend and AI, then deploy the frontend once its backend origin is set. Sign in with the seeded viewer in an incognito window. Verify the organization switcher, report exports, mobile navigation, and that viewer sessions cannot change invoices or run AI. With the private owner account, generate one synthetic reminder draft and verify it stays pending human review.
3. Keep a recording of the AI and local approved-mail workflows in case the hosted demo cold-starts or reaches its quota. Confirm the submission requirements and deadline in the contest invitation. [Official Build with Codex page](https://www.geeksforgeeks.org/build-with-codex)

## 3. Warm the demo before judging

Render Free can sleep after 15 minutes without inbound traffic. The next request wakes it, which can take about a minute. Three services kept awake continuously would use roughly 2,160 instance hours in 30 days, above the shared 750-hour free allowance. Use the script just before a rehearsal or judging slot. Let the services sleep after the session. [Render cold starts and instance-hour limits](https://render.com/articles/do-render-apps-sleep-or-have-cold-starts)

Run this in PowerShell from the repository root, replacing the three origins with the actual service URLs.

```powershell
./scripts/warm-demo.ps1 `
  -FrontendUrl 'https://YOUR-FRONTEND.onrender.com' `
  -BackendUrl 'https://YOUR-BACKEND.onrender.com' `
  -AiUrl 'https://YOUR-AI.onrender.com' `
  -DurationMinutes 45 `
  -IntervalMinutes 5
```

Use `-DurationMinutes 0` to warm and check each service once. The default first readiness check allows up to 120 seconds. The script checks for the PayFlow landing-page title and `{"status":"ok"}` on both health endpoints, so a provider loading screen does not count as ready. It sends only GET requests, requires zero credentials, never invokes Groq, and exits with an error if a service fails readiness. A session is capped at 120 minutes. Stop it at any time with `Ctrl+C`. These probes check service availability. Verify sign-in and AI from the application itself.

## 4. Show a Stripe payment without charging anyone

PayFlow currently records payments manually or matches bank CSV records. It does not yet have a Stripe adapter or a webhook endpoint. Use this standalone sandbox walkthrough and describe the PayFlow step as manual recording. This workflow does not require an API key in PayFlow.

1. Open the [Stripe Dashboard](https://dashboard.stripe.com/) and switch to a sandbox. Create a **one-time Payment Link** for a small portion of an open synthetic PayFlow invoice, such as ₹100 INR if your sandbox supports it. Use a synthetic label such as `PayFlow demo invoice`, and open the test link in a private browser window. [Stripe Payment Links](https://docs.stripe.com/payment-links/create)
2. Complete the sandbox checkout with Stripe's test card `4242 4242 4242 4242`, a future expiry, and any valid three-digit CVC. Use a synthetic email and any required synthetic billing fields. Check that the payment appears as successful in the same Stripe sandbox and copy its `pi_…` PaymentIntent ID. Never enter a real card. [Stripe test cards](https://docs.stripe.com/testing)
3. In PayFlow, sign in with the private owner account. Go to **Payments → Record payment**, choose the matching synthetic customer and invoice, use the same INR amount, choose **Card** if available or **Other**, and paste the PaymentIntent ID as the transaction reference. Confirm once. Verify the remaining invoice balance, receipt, Overview totals, and audit entry. The Stripe Dashboard event itself does not change the ledger.
4. If your region or account cannot access a Stripe sandbox, demonstrate PayFlow's manual payment flow with a synthetic reference such as `DEMO-PAY-001`. State that the standalone checkout was omitted. No live processing or charge is needed for submission.

### When test API keys would be needed

If automatic checkout is built later, use `pk_test_…` in the browser only when a Stripe client component requires it, `sk_test_…` only in the backend secret store, and the sandbox webhook's `whsec_…` only on the backend. Do not put even test secrets in Git, screenshots, or judge materials. [Stripe API keys](https://docs.stripe.com/keys) · [Webhook signature verification](https://docs.stripe.com/webhooks/signature)

Before calling that future flow integrated, verify the webhook signature against the raw request, reject live events, match the event's currency, amount, and Stripe object to the server-created tenant/invoice checkout record, and apply the payment once through the existing ledger transaction. Treat the checkout return page as confirmation UI only. Test success, failure, a repeated event, and a mismatched organization before enabling any automatic accounting.
