param(
  [Parameter(Mandatory = $true)]
  [string]$Installer
)

$ErrorActionPreference = 'Stop'
$uninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\*'
$existing = Get-ItemProperty "HKCU:\$uninstallKey", "HKLM:\$uninstallKey" -ErrorAction SilentlyContinue |
  Where-Object { $_.DisplayName -eq 'GCAN Factory Commander' }
if ($existing) { throw 'A GCAN Factory Commander installation already exists on this Windows account.' }

$base = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { [System.IO.Path]::GetTempPath() }
$fixture = Join-Path $base ("gcan-desktop-smoke-" + [guid]::NewGuid())
$install = Join-Path $fixture 'install'
$profile = Join-Path $fixture 'profile'
$log = Join-Path $profile 'factory-desktop.log'
New-Item -ItemType Directory -Path $profile -Force | Out-Null
$env:GCAN_DESKTOP_SMOKE_PROFILE = $profile

try {
  $installerProcess = Start-Process -FilePath (Resolve-Path $Installer).Path -ArgumentList ('/S /D=' + $install) -PassThru
  if (!$installerProcess.WaitForExit(120000)) {
    & taskkill.exe /PID $installerProcess.Id /T /F
    throw 'The NSIS installer timed out.'
  }
  if ($installerProcess.ExitCode -ne 0) { throw "Installer exit code $($installerProcess.ExitCode)." }
  $executable = Join-Path $install 'GCAN Factory Commander.exe'
  if (!(Test-Path $executable -PathType Leaf)) { throw 'Installed executable not found in the smoke directory.' }

  $process = Start-Process -FilePath $executable -ArgumentList '--gcan-desktop-smoke' -PassThru
  if (!$process.WaitForExit(60000)) {
    & taskkill.exe /PID $process.Id /T /F
    throw 'The installed application timed out.'
  }
  if ($process.ExitCode -ne 0) { throw "Installed application exit code $($process.ExitCode)." }
  $evidence = Select-String -LiteralPath $log -Pattern 'GCAN_DESKTOP_SMOKE_PASS http://127\.0\.0\.1:(\d+)/factory PID=(\d+)' |
    Select-Object -Last 1
  if (!$evidence) { throw 'Installed application did not render the Factory page.' }
  $serverPid = [int]$evidence.Matches[0].Groups[2].Value
  if (Get-Process -Id $serverPid -ErrorAction SilentlyContinue) { throw 'The Factory server process survived app exit.' }
  $client = [System.Net.Sockets.TcpClient]::new()
  try {
    $connection = $client.ConnectAsync('127.0.0.1', [int]$evidence.Matches[0].Groups[1].Value)
    try { [void]$connection.Wait(1000) } catch [System.AggregateException] { }
    if ($client.Connected) { throw 'The Factory server still accepts connections after app exit.' }
  } finally {
    $client.Dispose()
  }
  Write-Output $evidence.Line
} finally {
  if (Test-Path $log) {
    Copy-Item -LiteralPath $log -Destination (Join-Path (Get-Location) 'desktop/dist/factory-desktop-smoke.log')
  }
  Remove-Item Env:\GCAN_DESKTOP_SMOKE_PROFILE -ErrorAction SilentlyContinue
  $uninstaller = Get-ChildItem -LiteralPath $install -Filter 'Uninstall*.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($uninstaller) {
    $cleanup = Start-Process -FilePath $uninstaller.FullName -ArgumentList '/S' -Wait -PassThru
    if ($cleanup.ExitCode -ne 0) { throw "Smoke uninstaller exit code $($cleanup.ExitCode)." }
  }
  Remove-Item -LiteralPath $fixture -Recurse -Force
}
