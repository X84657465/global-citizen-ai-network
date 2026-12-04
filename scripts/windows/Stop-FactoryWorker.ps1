[CmdletBinding()]
param(
  [ValidateRange(1, 120)]
  [int]$TimeoutSeconds = 30
)

$ErrorActionPreference = "Stop"
$taskName = "GCAN Factory Worker"
$task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if (-not $task) {
  throw "GCAN Factory Worker scheduled task is not installed."
}
if ($task.State -ne "Running") {
  throw "GCAN Factory Worker is not running (state: $($task.State))."
}

$localRoot = Join-Path $env:LOCALAPPDATA "GCAN\Factory"
New-Item -ItemType Directory -Path $localRoot -Force | Out-Null
$stopFilePath = Join-Path $localRoot "worker-supervisor.stop"
$tempPath = $stopFilePath + "." + [guid]::NewGuid().ToString("N") + ".tmp"
try {
  [System.IO.File]::WriteAllText(
    $tempPath,
    "operator-stop",
    [System.Text.UTF8Encoding]::new($false)
  )
  Move-Item -LiteralPath $tempPath -Destination $stopFilePath -Force

  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  do {
    Start-Sleep -Milliseconds 500
    $task = Get-ScheduledTask -TaskName $taskName -ErrorAction Stop
    if ($task.State -ne "Running") {
      Write-Output "GCAN Factory Worker stopped gracefully."
      exit 0
    }
  } while ((Get-Date) -lt $deadline)

  throw "Stop request was sent, but the scheduled task is still running. Inspect $localRoot\logs\worker-supervisor.log."
} finally {
  Remove-Item -LiteralPath $tempPath -Force -ErrorAction SilentlyContinue
}
