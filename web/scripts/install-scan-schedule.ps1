param(
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).ProviderPath
$taskName = 'career-ops recurring scan'
$node = (Get-Command node.exe -ErrorAction Stop).Source
$runner = Join-Path $PSScriptRoot 'scheduled-jobs-runner.mjs'
$script = Join-Path $PSScriptRoot 'scheduled-jobs-task.mjs'

foreach ($file in @($runner, $script)) {
  if (-not (Test-Path -LiteralPath $file)) {
    throw "Scheduled job runner not found: $file"
  }
}

# The task's arguments are wrapped in double quotes, and Task Scheduler expands
# %VARIABLE% in them, so a value holding either cannot be passed through unchanged.
function Assert-TaskValue([string]$name, [string]$value) {
  if ($value -match '["%\r\n\x00]') {
    throw "$name must not contain a double quote, a percent sign or a line break: $value"
  }
}

# A quoted argument's trailing backslashes would escape the closing quote, so they double.
function ConvertTo-TaskArgument([string]$value) {
  '"' + ($value -replace '(\\+)$', '$1$1') + '"'
}

# Keep the runner on the same store as the web app: the task gets only the user's
# saved environment, so the path overrides set in this shell travel as arguments.
# An unset one goes as an empty value, which removes a saved value of the same name.
$envArgs = @()
foreach ($name in @('CAREER_OPS_ROOT', 'CAREER_OPS_DATA_DIR', 'CAREER_OPS_SCHEDULED_JOBS_PATH')) {
  $value = [string][Environment]::GetEnvironmentVariable($name, 'Process')
  Assert-TaskValue $name $value
  $envArgs += @('--env', "$name=$value")
}

# Runner errors go to scheduled-jobs.log beside the store, as on macOS and Linux.
$log = & $node $script --print-log-path
if ($LASTEXITCODE -ne 0 -or -not $log) {
  throw 'Could not resolve the scheduled jobs store path.'
}
$log = "$log".Trim()

Assert-TaskValue 'The node path' $node
Assert-TaskValue 'The repository path' $root
Assert-TaskValue 'The log path' $log

$currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$argument = (@($script) + $envArgs + @('--log', $log) | ForEach-Object { ConvertTo-TaskArgument $_ }) -join ' '
$action = New-ScheduledTaskAction -Execute $node -Argument $argument -WorkingDirectory $root

# 1. Daily 02:00 AM local (IST) execution.
$dailyTrigger = New-ScheduledTaskTrigger -Daily -At '02:00'
# 2. Automatic catch-up 1 minute after Windows startup / user logon when laptop was off at 02:00 AM.
$logonTrigger = New-ScheduledTaskTrigger -AtLogOn -User $currentUser
$logonTrigger.Delay = 'PT1M'
# 3. 15-minute repetition window for bounded offline/transient retries and queue checks.
$retryTrigger = New-ScheduledTaskTrigger -Once -At '02:00' -RepetitionInterval (New-TimeSpan -Minutes 15)

$triggers = @($dailyTrigger, $logonTrigger, $retryTrigger)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 2)
$principal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType Interactive -RunLevel Limited

if ($DryRun) {
  $preview = [PSCustomObject]@{
    taskName         = $taskName
    execute          = $node
    argument         = $argument
    workingDirectory = $root
    logPath          = $log
    userId           = $principal.UserId
    logonType        = $principal.LogonType.ToString()
    runLevel         = $principal.RunLevel.ToString()
    startWhenAvailable = $settings.StartWhenAvailable
    wakeToRun        = $settings.WakeToRun
    multipleInstances = $settings.MultipleInstances.ToString()
    executionTimeLimit = $settings.ExecutionTimeLimit
    triggers         = @(
      'Daily at 02:00 AM local (Asia/Kolkata)',
      'AtLogOn (Delay: PT1M) for catch-up when laptop was off',
      'Repetition every 15 minutes for bounded offline retries'
    )
  }
  $preview | ConvertTo-Json -Depth 4
  exit 0
}

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $triggers -Settings $settings -Principal $principal -Description 'Career Ops daily 2:00 AM IST discovery & scheduled-jobs worker with login catch-up and 15-minute bounded retries (local-only; current user must be logged in)' -Force | Out-Null
$registered = Get-ScheduledTask -TaskName $taskName -ErrorAction Stop
$actual = $registered.Principal
$sameUser = ($actual.UserId -eq $principal.UserId) -or ($principal.UserId -eq "$env:COMPUTERNAME\$($actual.UserId)")
if (-not $sameUser -or $actual.LogonType.ToString() -notin @('Interactive', 'InteractiveToken') -or $actual.RunLevel.ToString() -ne 'Limited') {
  throw "Scheduled task '$taskName' has an unexpected security context (UserId=$($actual.UserId), LogonType=$($actual.LogonType), RunLevel=$($actual.RunLevel)); refusing to continue."
}
Write-Output "Installed '$taskName' for $($principal.UserId) (interactive; the user must be logged in)."
Write-Output "Runner errors: $log"
