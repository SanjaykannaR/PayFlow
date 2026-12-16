param()

$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $repoRoot

if ($env:PAYFLOW_DEMO_RESET_CONFIRM -ne "reset-payflow-demo") {
  throw "Set PAYFLOW_DEMO_RESET_CONFIRM=reset-payflow-demo to delete and recreate only the payflow-demo Compose project's data volume."
}
if (-not (Test-Path -LiteralPath ".env")) { throw "Copy .env.example to .env and set local demo values first." }
if (-not $env:DEMO_OWNER_PASSWORD -and -not ((Get-Content .env) -match "^DEMO_OWNER_PASSWORD=.{12,}$")) {
  throw "Set DEMO_OWNER_PASSWORD to a development-only password of at least 12 characters in .env or the process environment."
}

$env:PAYFLOW_POSTGRES_HOST_PORT = "55432"
$env:PAYFLOW_REDIS_HOST_PORT = "56379"
$env:PAYFLOW_MAILPIT_SMTP_HOST_PORT = "11025"
$env:PAYFLOW_MAILPIT_UI_HOST_PORT = "18025"
$env:POSTGRES_PASSWORD = if ($env:POSTGRES_PASSWORD) { $env:POSTGRES_PASSWORD } else {
  ((Get-Content .env | Where-Object { $_ -like "POSTGRES_PASSWORD=*" } | Select-Object -First 1) -split "=", 2)[1]
}
if (-not $env:POSTGRES_PASSWORD) { throw "Set POSTGRES_PASSWORD in .env." }

$databaseLine = Get-Content .env | Where-Object { $_ -like "DATABASE_URL=*" } | Select-Object -First 1
if (-not $databaseLine) { throw "Set DATABASE_URL in .env." }
$database = [System.UriBuilder]::new($databaseLine.Substring("DATABASE_URL=".Length))
$database.Host = "127.0.0.1"
$database.Port = 55432
$database.Path = "/payflow"
$env:DATABASE_URL = $database.Uri.AbsoluteUri
$env:REDIS_URL = "redis://127.0.0.1:56379"
$env:SMTP_URL = "smtp://127.0.0.1:11025"
$env:TEST_MAILPIT_URL = "http://127.0.0.1:18025"
$env:API_PORT = "3011"
$env:BETTER_AUTH_URL = "http://127.0.0.1:3011"
$env:FRONTEND_ORIGIN = "http://localhost:3010"
$env:REMINDER_SANDBOX_ONLY = "1"
$env:PAYFLOW_WORKFLOW_WORKER = "1"

Write-Host "Resetting the isolated payflow-demo Compose project. Other Compose projects and their volumes are not targeted."
docker compose -p payflow-demo down --volumes --remove-orphans
if ($LASTEXITCODE -ne 0) { throw "Could not stop the demo Compose project." }
docker compose -p payflow-demo up -d --wait
if ($LASTEXITCODE -ne 0) { throw "Could not start the demo PostgreSQL, Redis, and Mailpit services." }

pnpm db:migrate
if ($LASTEXITCODE -ne 0) { throw "Demo database migration failed." }
pnpm --filter @payflow/backend build
if ($LASTEXITCODE -ne 0) { throw "Backend build failed." }
pnpm --filter @payflow/frontend build
if ($LASTEXITCODE -ne 0) { throw "Frontend build failed." }

$backend = Start-Process -FilePath "node.exe" -ArgumentList @("--env-file-if-exists=../../.env", "dist/main.js") `
  -WorkingDirectory (Join-Path $repoRoot "apps/backend") -WindowStyle Hidden -PassThru
$frontend = Start-Process -FilePath "node.exe" -ArgumentList @("node_modules/next/dist/bin/next", "start", "-p", "3010") `
  -WorkingDirectory (Join-Path $repoRoot "apps/frontend") -WindowStyle Hidden -PassThru

try {
  $ready = $false
  for ($attempt = 0; $attempt -lt 30; $attempt++) {
    try {
      $health = Invoke-RestMethod "http://127.0.0.1:3011/api/v1/health" -TimeoutSec 2
      if ($health.status -eq "ok") { $ready = $true; break }
    } catch { Start-Sleep -Seconds 1 }
  }
  if (-not $ready) { throw "The local demo API did not become healthy." }
  pnpm --filter @payflow/backend seed:receivables
  if ($LASTEXITCODE -ne 0) { throw "Synthetic demo seed failed." }
  Write-Host "Demo reset complete. Open http://localhost:3010/workspace. Mailpit is at http://127.0.0.1:18025."
  Write-Host "Demo login emails and the password are documented in docs/contest/demo-script.md."
} catch {
  Stop-Process -Id $backend.Id, $frontend.Id -Force -ErrorAction SilentlyContinue
  throw
}
