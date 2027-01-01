param([switch]$StartTargets, [switch]$CheckOnly, [switch]$NoGui, [string]$Config = "$PSScriptRoot/isolated.json")
$ErrorActionPreference = 'Stop'
(Get-Location).Path
$settings = Get-Content -LiteralPath $Config -Raw | ConvertFrom-Json -AsHashtable
$root = $settings.root
$ownerFile = Join-Path $root 'manual-owner.json'
$runId = [guid]::NewGuid().ToString()
$runFile = Join-Path $root "manual-owner-$runId.json"
$owners = [System.Collections.Generic.List[object]]::new()
function Save-Owners {
 $record = @{runId=$runId; processes=@($owners.ToArray()); stop='Runtime: use GUI normal stop or the private local control command for this exact HOME. GUI: close its window. Foreground management: Ctrl+C; redirected management: verify PID/startTime/path before Stop-Process. Never remove writer claims.'}
 $record | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath "$runFile.tmp"
 Move-Item -LiteralPath "$runFile.tmp" -Destination $runFile -Force
 Copy-Item -LiteralPath $runFile -Destination "$ownerFile.tmp" -Force
 Move-Item -LiteralPath "$ownerFile.tmp" -Destination $ownerFile -Force
}
# Finish all checks before the first spawn, including the management port and CLI digests.
if (!$NoGui -and (Get-Process -Name pakka-gui-native -ErrorAction SilentlyContinue)) { throw 'Close the existing Pakka GUI before isolated acceptance.' }
if (!(Test-Path -LiteralPath $root -PathType Container)) { throw 'Isolation root missing' }
if (Test-Path -LiteralPath $ownerFile) {
 $prior = Get-Content -LiteralPath $ownerFile -Raw | ConvertFrom-Json
 foreach ($row in $prior.processes) {
  $p = Get-Process -Id $row.id -ErrorAction SilentlyContinue
  if ($p -and $p.StartTime.ToUniversalTime().ToString('o') -eq $row.startTime) { throw "Previous owned process still alive: $($row.role) PID $($row.id). See $ownerFile" }
 }
}
$jobs = @()
if ($StartTargets) { $jobs += $settings.targets }
if (!$NoGui) { $jobs += $settings.gui }
foreach ($entry in $settings.files) {
 if ((Get-FileHash -LiteralPath $entry.path -Algorithm SHA256).Hash -ne $entry.sha256) { throw "Fixed candidate changed: $($entry.path)" }
}
foreach ($job in $jobs) {
 if (!(Test-Path -LiteralPath $job.exe -PathType Leaf)) { throw "Executable missing: $($job.exe)" }
 if (!(Test-Path -LiteralPath $job.cwd -PathType Container)) { throw "Working directory missing: $($job.cwd)" }
 if ($job.claim -and (Test-Path -LiteralPath $job.claim)) { throw "Target already running or needs reconciliation: $($job.role)" }
 foreach ($port in $job.ports) {
  if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) { throw "Port $port occupied; no process started." }
 }
}
if ($CheckOnly) { Write-Output 'Preflight passed; no process started.'; return }
Save-Owners
try {
 foreach ($job in $jobs) {
  $argsForStart = @{FilePath=$job.exe;WorkingDirectory=$job.cwd;PassThru=$true;Environment=$settings.environment;RedirectStandardOutput=(Join-Path $root "$runId-$($job.role).stdout");RedirectStandardError=(Join-Path $root "$runId-$($job.role).stderr")}
  if ($job.arguments.Count) { $argsForStart.ArgumentList = $job.arguments }
  if ($job.environment) { $argsForStart.Environment=$settings.environment.Clone(); foreach ($key in $job.environment.Keys) {$argsForStart.Environment[$key]=$job.environment[$key]} }
  $p = Start-Process @argsForStart
  # Register immediately, before waiting, starting another process, or starting GUI.
  $row = @{role=$job.role;id=$p.Id;startTime=$p.StartTime.ToUniversalTime().ToString('o');path=$p.Path;arguments=$job.arguments;home=$job.environment.PAKKA_HOME;state='started'}
  if (!$row.path) { $row.state='path-pending' }
  $owners.Add($row)
  Save-Owners
  if ($p.WaitForExit(300)) { $row.state="exited:$($p.ExitCode)"; Save-Owners; throw "Process exited during startup: $($job.role)" }
  # Windows can return a live process before its image is readable. Recheck
  # the same child after the startup wait; the configured exe is only intent.
  if (!$row.path) {
   $p.Refresh()
   $row.path = $p.Path
   $row.state = if ($row.path) { 'started' } else { 'path-unavailable' }
   Save-Owners
   if (!$row.path) { throw "Process path unavailable: $($job.role). See $ownerFile" }
  }
 }
 Write-Output "Started isolated candidate. Owner record: $runFile"
} catch {
 Write-Output "Startup failed. Exact spawned process identities follow; verify current liveness before stopping. Owner record: $runFile"
 $owners.ToArray() | ConvertTo-Json -Depth 5 | Write-Output
 Write-Output 'Normally stop Runtime through GUI/private control; close GUI; stop management after verifying its PID/start time/path. Never delete claims or kill unrelated Runtime processes.'
 throw
}
