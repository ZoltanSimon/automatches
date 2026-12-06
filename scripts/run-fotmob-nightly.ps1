# Runs the nightly FotMob jobs on the running app (club map sync, match data, transfers) and
# appends the result to logs/fotmob-nightly.log.
#
# Called at the end of run-import-and-update-matches.ps1, so it runs after new matches are
# imported:   & "$PSScriptRoot\run-fotmob-nightly.ps1"
# Can also be run by hand:  powershell -ExecutionPolicy Bypass -File scripts\run-fotmob-nightly.ps1

param(
  [string]$BaseUrl = "http://localhost:3000"
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $repoRoot "logs"
$logFile = Join-Path $logDir "fotmob-nightly.log"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

function Write-NightlyLog([string]$message) {
  $line = "[{0}] {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $message
  Add-Content -Path $logFile -Value $line -Encoding UTF8
  Write-Output $line
}

Write-NightlyLog "FotMob nightly: starting"
try {
  # All three steps run inside one request; it answers when they're done (typically 10-25 minutes).
  $result = Invoke-RestMethod -Uri "$BaseUrl/api/fotmob-nightly" -Method Get -TimeoutSec 7200
  foreach ($name in @("team-map", "match-data", "transfers")) {
    $step = $result.steps.$name
    Write-NightlyLog ("{0}: {1}" -f $name, ($step | ConvertTo-Json -Compress -Depth 4))
  }
  if ($result.block.blocked) {
    Write-NightlyLog ("FotMob is blocking us until {0} ({1})" -f $result.block.until, $result.block.reason)
  }
  Write-NightlyLog ("FotMob nightly: done in {0}s" -f [math]::Round($result.elapsedMs / 1000))
  exit 0
} catch {
  Write-NightlyLog ("FotMob nightly: FAILED - {0}" -f $_.Exception.Message)
  exit 1
}
