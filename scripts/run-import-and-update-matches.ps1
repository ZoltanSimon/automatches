# Triggers the "Import + update matches" job on the running app container
# and appends the result to logs/import-and-update-matches.log.

param(
  [string]$BaseUrl = "http://localhost:3000",
  [int]$TimeoutSec = 14400  # 4 hours; the job can take a while
)

$ErrorActionPreference = "Stop"
$logDir = Join-Path $PSScriptRoot "..\logs"
New-Item -ItemType Directory -Force $logDir | Out-Null
$logFile = Join-Path $logDir "import-and-update-matches.log"

function Write-Log([string]$message) {
  $line = "[{0}] {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $message
  Add-Content -Path $logFile -Value $line -Encoding utf8
  Write-Output $line
}

Write-Log "Starting import-and-update-matches..."
$exitCode = 0
try {
  $result = Invoke-RestMethod -Uri "$BaseUrl/api/import-and-update-matches" -Method Get -TimeoutSec $TimeoutSec
  Write-Log ("Done: {0} leagues updated, {1}/{2} match files saved, {3:N0}s" -f `
    $result.leagueUpdate.updatedLeagues, $result.hydration.savedCount, $result.missingMatches, ($result.elapsedMs / 1000))
} catch {
  $status = $_.Exception.Response.StatusCode.value__
  if ($status -eq 409) {
    Write-Log "Skipped: job is already running."
  } else {
    Write-Log "FAILED (HTTP $status): $($_.Exception.Message)"
    $exitCode = 1
  }
}

# FotMob club map, match data and transfers. Runs even if the import failed: it doesn't depend on it.
# Logs to logs/fotmob-nightly.log.
Write-Log "Starting FotMob nightly (see fotmob-nightly.log)..."
& (Join-Path $PSScriptRoot "run-fotmob-nightly.ps1") -BaseUrl $BaseUrl
if ($LASTEXITCODE -ne 0) {
  Write-Log "FotMob nightly FAILED (see fotmob-nightly.log)"
  $exitCode = 1
}

exit $exitCode
