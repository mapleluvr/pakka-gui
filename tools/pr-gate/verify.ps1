param([Parameter(Mandatory)][string]$Candidate, [Parameter(Mandatory)][string]$Evidence)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force -Path $Evidence | Out-Null
$steps = @(
  @{ Name = 'install'; Exe = 'npm.cmd'; Args = @('ci','--no-audit','--no-fund') },
  @{ Name = 'build'; Exe = 'npm.cmd'; Args = @('run','build') },
  @{ Name = 'types'; Exe = 'npm.cmd'; Args = @('run','check') },
  @{ Name = 'frontend-tests'; Exe = 'npm.cmd'; Args = @('test') },
  @{ Name = 'driver-install'; Exe = 'npm.cmd'; Args = @('ci','--prefix','tools/pakka-gui-ctl','--no-audit','--no-fund') },
  @{ Name = 'driver-tests'; Exe = 'npm.cmd'; Args = @('test','--prefix','tools/pakka-gui-ctl') },
  @{ Name = 'rust-tests'; Exe = 'cargo.exe'; Args = @('test','--locked','--manifest-path','apps/tauri/Cargo.toml') },
  @{ Name = 'native-build'; Exe = 'npm.cmd'; Args = @('run','tauri:windows') }
)
Push-Location $Candidate
try {
  foreach ($step in $steps) {
    $log = Join-Path $Evidence ($step.Name + '.log')
    $arguments = $step.Args
    & $step.Exe @arguments *> $log
    $code = $LASTEXITCODE
    Write-Output ($step.Name + ': ' + $(if ($code -eq 0) { 'PASS' } else { 'FAIL' }))
    if ($code -ne 0) {
      # Publish bounded diagnostic identities, never the raw log or assertion values.
      $lines = Get-Content -LiteralPath $log
      $identities = foreach ($line in $lines) {
        if ($line -match '^test ([\w:]+) \.\.\. FAILED$') { 'failed test: ' + $Matches[1] }
        elseif ($line -match '^error(?:\[E[0-9]+\])?: (.+)$') { 'compiler: ' + $Matches[1] }
        elseif ($line -match "^thread '[\w:]+' .*panicked at ([\w/\\.:-]+):$") { 'panic location: ' + $Matches[1] }
        elseif ($line -match '^called .*Err.*value: ([A-Za-z][A-Za-z0-9_]*)') { 'error kind: ' + $Matches[1] }
        elseif ($line -match '^npm error code ([A-Z0-9_]+)$') { 'npm: ' + $Matches[1] }
      }
      $identities | Select-Object -Unique -First 8 | ForEach-Object { Write-Output $_ }
      throw ($step.Name + ' failed; raw output remains on the executor')
    }
  }
  $version = (Get-Content apps/gui/package.json -Raw | ConvertFrom-Json).version
  $paths = @('apps/tauri/target/release/pakka-gui-native.exe') +
    @(Get-ChildItem apps/tauri/target/release/bundle/nsis/*.exe | ForEach-Object FullName) +
    @(Get-ChildItem apps/tauri/target/release/bundle/msi/*.msi | ForEach-Object FullName)
  if ($paths.Count -ne 3) { throw 'Expected EXE, NSIS and MSI' }
  if ((Get-Item $paths[0]).VersionInfo.ProductVersion -ne $version) { throw 'Native product version mismatch' }
  Write-Output ('Windows EXE/NSIS/MSI: PASS; version ' + $version)
} finally { Pop-Location }
