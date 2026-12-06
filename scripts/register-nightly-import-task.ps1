# Registers a Windows scheduled task that runs run-import-and-update-matches.ps1 every day at 2:00 AM.
# Run once:  powershell -ExecutionPolicy Bypass -File scripts\register-nightly-import-task.ps1
# Remove:    Unregister-ScheduledTask -TaskName "GenerationFootball Import + Update Matches" -Confirm:$false

$taskName = "GenerationFootball Import + Update Matches"
$script = Join-Path $PSScriptRoot "run-import-and-update-matches.ps1"

$action = New-ScheduledTaskAction -Execute "powershell.exe" `
  -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$script`""
$trigger = New-ScheduledTaskTrigger -Daily -At 2:00AM
$settings = New-ScheduledTaskSettingsSet `
  -StartWhenAvailable `
  -WakeToRun `
  -ExecutionTimeLimit (New-TimeSpan -Hours 7) `
  -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings `
  -Description "Calls /api/import-and-update-matches on the local app container." -Force | Out-Null

Write-Output "Registered '$taskName' (daily at 2:00 AM). Log: logs\import-and-update-matches.log"
