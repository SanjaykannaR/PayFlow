[CmdletBinding()]
param(
  [Parameter(Mandatory)][uri]$FrontendUrl,
  [Parameter(Mandatory)][uri]$BackendUrl,
  [Parameter(Mandatory)][uri]$AiUrl,
  [ValidateRange(0, 120)][int]$DurationMinutes = 45,
  [ValidateRange(2, 10)][int]$IntervalMinutes = 5,
  [ValidateRange(10, 180)][int]$StartupTimeoutSeconds = 120
)

$ErrorActionPreference = 'Stop'

function Get-ProbeUrl([uri]$BaseUrl, [string]$Path) {
  if (-not $BaseUrl.IsAbsoluteUri -or $BaseUrl.UserInfo -or
      $BaseUrl.AbsolutePath -ne '/' -or $BaseUrl.Query -or $BaseUrl.Fragment -or
      ($BaseUrl.Scheme -ne 'https' -and -not ($BaseUrl.Scheme -eq 'http' -and $BaseUrl.IsLoopback))) {
    throw 'Enter a bare HTTPS service origin or a loopback HTTP origin for local testing.'
  }
  return [uri]::new($BaseUrl, $Path)
}

$targets = @(
  @{ Name = 'Frontend'; Url = Get-ProbeUrl $FrontendUrl '/'; IsFrontend = $true }
  @{ Name = 'Backend'; Url = Get-ProbeUrl $BackendUrl '/api/v1/health'; IsFrontend = $false }
  @{ Name = 'AI'; Url = Get-ProbeUrl $AiUrl '/health'; IsFrontend = $false }
)

function Test-DemoEndpoint($Target, [int]$TimeoutSeconds) {
  try {
    $response = Invoke-WebRequest -Uri $Target.Url -Method Get -UseBasicParsing -MaximumRedirection 0 `
      -TimeoutSec $TimeoutSeconds
    if ($response.StatusCode -ne 200) { return $false }
    if ($Target.IsFrontend) { return $response.Content -match '<title>PayFlow AI</title>' }
    return ($response.Content | ConvertFrom-Json).status -eq 'ok'
  } catch {
    return $false
  }
}

$window = [Diagnostics.Stopwatch]::StartNew()
do {
  $round = [Diagnostics.Stopwatch]::StartNew()
  $roundBudget = $StartupTimeoutSeconds
  if ($DurationMinutes -gt 0) {
    $roundBudget = [Math]::Min($roundBudget, ($DurationMinutes * 60) - $window.Elapsed.TotalSeconds)
  }
  $pending = @($targets)
  while ($pending.Count -gt 0 -and $round.Elapsed.TotalSeconds -lt $roundBudget) {
    $remainingTargets = @()
    foreach ($target in $pending) {
      $remainingSeconds = [int][Math]::Floor($roundBudget - $round.Elapsed.TotalSeconds)
      if ($remainingSeconds -gt 0 -and (Test-DemoEndpoint $target ([Math]::Min(8, $remainingSeconds)))) {
        Write-Host ('{0:HH:mm:ss}  {1} ready' -f (Get-Date), $target.Name)
      } else {
        $remainingTargets += $target
      }
    }
    $pending = $remainingTargets
    $secondsUntilDeadline = [int][Math]::Floor($roundBudget - $round.Elapsed.TotalSeconds)
    if ($pending.Count -eq 0 -or $secondsUntilDeadline -le 0) { break }
    Start-Sleep -Seconds ([Math]::Min(5, $secondsUntilDeadline))
  }
  if ($pending.Count -gt 0) {
    throw ('Demo readiness check timed out for ' + (($pending | ForEach-Object { $_.Name }) -join ', ') + '.')
  }
  $secondsLeft = [int][Math]::Floor(($DurationMinutes * 60) - $window.Elapsed.TotalSeconds)
  $intervalSeconds = $IntervalMinutes * 60
  if ($secondsLeft -lt $intervalSeconds) { break }
  Start-Sleep -Seconds $intervalSeconds
} while ($window.Elapsed.TotalMinutes -lt $DurationMinutes)

Write-Host 'Demo warm-up finished.'
