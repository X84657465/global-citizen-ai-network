[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
Set-Location $repoRoot

$localRoot = Join-Path $env:LOCALAPPDATA "GCAN\Factory"
$logRoot = Join-Path $localRoot "logs"
$spoolRoot = Join-Path $localRoot "inbox"
New-Item -ItemType Directory -Path $localRoot, $logRoot, $spoolRoot -Force | Out-Null

$branch = (& git -C $repoRoot branch --show-current 2>$null | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($branch)) {
  throw "Factory Worker startup requires a checked-out Git branch."
}

$node = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $node) { $node = Get-Command node -ErrorAction SilentlyContinue }
if (-not $node) { throw "Node.js 22 or later is required." }

$env:GCAN_FACTORY_DB = Join-Path $localRoot "factory-local.sqlite"
$stopFilePath = Join-Path $localRoot "worker-supervisor.stop"
$env:GCAN_FACTORY_STOP_FILE = $stopFilePath
$env:GCAN_FACTORY_REPOSITORY = "X84657465/global-citizen-ai-network"
$env:GCAN_FACTORY_BASE_BRANCH = $branch
$env:GCAN_FACTORY_SPOOL_DIR = $spoolRoot
$env:GCAN_FACTORY_SANDBOX_TESTS = "1"
$env:GCAN_FACTORY_COORDINATOR_URL = ""
$env:GCAN_FACTORY_COORDINATOR_ANON_KEY = ""
$env:ACTIONS_ID_TOKEN_REQUEST_URL = ""
$env:ACTIONS_ID_TOKEN_REQUEST_TOKEN = ""
$env:GITHUB_RUN_ID = ""
$env:GITHUB_RUN_ATTEMPT = ""
$env:GITHUB_REPOSITORY = ""
if ([string]::IsNullOrWhiteSpace($env:OLLAMA_BASE_URL)) {
  $env:OLLAMA_BASE_URL = "http://127.0.0.1:11434"
}

$mutexName = "Local\GCAN.Factory.Worker.Supervisor"
$mutex = New-Object -TypeName System.Threading.Mutex -ArgumentList @($false, $mutexName)
$ownsMutex = $false
try {
  try { $ownsMutex = $mutex.WaitOne(0) }
  catch [System.Threading.AbandonedMutexException] { $ownsMutex = $true }
  if (-not $ownsMutex) {
    Write-Output "GCAN Factory Worker supervisor is already running."
    exit 0
  }

  # Never clear the stop request here: Task Scheduler can report Running before this
  # process acquires the mutex, so a concurrent operator request must remain pending.

  $launcherPath = Join-Path $repoRoot "scripts\factory-local-supervisor-launcher.mjs"
  if (-not (Test-Path -LiteralPath $launcherPath -PathType Leaf)) {
    throw "Factory supervisor launcher was not found."
  }

  $logPath = Join-Path $logRoot "worker-supervisor.log"
  Add-Content -LiteralPath $logPath -Value ([Environment]::NewLine + "[" + (Get-Date -Format o) + "] Factory Worker supervisor starting.")
  & $node.Source $launcherPath >> $logPath 2>&1
  exit $LASTEXITCODE
}
finally {
  if ($ownsMutex) { $mutex.ReleaseMutex() }
  $mutex.Dispose()
}
