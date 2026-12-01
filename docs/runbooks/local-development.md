# Local development

Requirements are Node.js 24 or newer, pnpm 11.25.0, Python 3.12 or newer with uv, and Docker Compose with a running Docker engine.

From the repository root, copy `.env.example` to `.env` before starting services. The example credentials are for local development. Keep the PostgreSQL password and the password in `DATABASE_URL` in sync.

```sh
pnpm install --frozen-lockfile
uv sync --locked --project services/ai
docker compose up -d --wait
pnpm db:migrate
pnpm build
pnpm typecheck
```

Run each application in a separate terminal.

| Application | Command | Local URL |
| --- | --- | --- |
| Frontend | `pnpm dev:frontend` | http://localhost:3000 |
| Backend | `pnpm dev:backend` | http://localhost:3001/api/v1/health |
| AI service | `uv run --locked --project services/ai uvicorn payflow_ai.main:app --app-dir services/ai/src --port 8000` | http://localhost:8000/health |

The API serves OpenAPI JSON at http://localhost:3001/api/v1/docs-json. Use `docker compose ps` to check PostgreSQL and Redis health. Run `docker compose down` to stop the dependencies while preserving local data.
