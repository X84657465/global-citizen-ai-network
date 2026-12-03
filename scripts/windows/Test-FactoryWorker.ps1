[CmdletBinding()]
param(
  [switch]$InstallStartup,
  [switch]$NoInstall,
  [switch]$SkipUnitTests,
  [switch]$SkipAI,
  [switch]$CI
)

$ErrorActionPreference = "Stop"
$script:RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
Set-Location $script:RepoRoot
$script:CliPath = Join-Path $script:RepoRoot "scripts\factory-local.mjs"
$script:NodeExe = $null
$script:NodeReady = $false
$script:passedCount = 0
$script:blockedCount = 0
$script:failedCount = 0
$script:reportLines = @()
$startedAt = (Get-Date).ToUniversalTime().ToString("o")
$branch = ""
$repoHead = ""
$repoVerified = $false
$localRoot = Join-Path $env:LOCALAPPDATA "GCAN\Factory"
$reportRoot = Join-Path $localRoot "reports"
New-Item -ItemType Directory -Path $reportRoot -Force | Out-Null
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$reportPath = Join-Path $reportRoot ("one-click-test-" + $stamp + ".txt")
$latestPath = Join-Path $reportRoot "latest-one-click-test.txt"
$tempRoot = Join-Path $env:TEMP ("gcan-factory-one-click-" + [guid]::NewGuid().ToString("N"))
$script:TempRoot = $tempRoot
New-Item -ItemType Directory -Path $tempRoot -Force | Out-Null
# Keep only the local diagnostic TAP logs outside the disposable task databases.
# CI already captures the same output in the workflow log.
$evidenceRoot = $tempRoot
if (-not $CI) {
  $evidenceRoot = Join-Path $reportRoot ("evidence-" + $stamp + "-" + [guid]::NewGuid().ToString("N"))
  New-Item -ItemType Directory -Path $evidenceRoot -Force | Out-Null
}

function Add-Check {
  param([string]$Name, [string]$Status, [string]$Detail)
  $line = "[" + $Status + "] " + $Name + " - " + $Detail
  $script:reportLines += $line
  switch ($Status) {
    "PASS" { $script:passedCount++ }
    "FAIL" { $script:failedCount++ }
    default { $script:blockedCount++ }
  }
  Write-Host $line
}

function Invoke-FactoryJson {
  param([string[]]$Arguments, [switch]$AllowFailure)
  $stderrPath = Join-Path $script:TempRoot ("cli-stderr-" + [guid]::NewGuid().ToString("N") + ".log")
  # Windows PowerShell 5.1 can turn native stderr (including SQLite warnings)
  # into terminating errors under Stop. Capture it and judge the native exit code.
  $previousErrorAction = $ErrorActionPreference
  try {
    $ErrorActionPreference = "Continue"
    $output = & $script:NodeExe $script:CliPath @Arguments 2> $stderrPath
    $exitCode = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $previousErrorAction
  }
  $raw = ($output | Out-String).Trim()
  $stderr = ""
  if (Test-Path -LiteralPath $stderrPath) {
    $stderr = (Get-Content -LiteralPath $stderrPath -Raw -ErrorAction SilentlyContinue | Out-String).Trim()
  }
  if ($exitCode -ne 0 -and -not $AllowFailure) {
    throw ("Factory CLI failed (" + $exitCode + "): " + $raw + " " + $stderr)
  }
  try {
    $value = ConvertFrom-Json -InputObject $raw -ErrorAction Stop
  } catch {
    throw ("Factory CLI did not return valid JSON: " + $raw)
  }
  return [pscustomobject]@{ Value = $value; ExitCode = $exitCode; Raw = $raw; Stderr = $stderr }
}


function Invoke-FactoryNativeExitCode {
  param([string]$Executable, [string[]]$Arguments)
  # Windows PowerShell 5.1 promotes native stderr to NativeCommandError when
  # ErrorActionPreference is Stop. Authentication failures are expected input,
  # so capture the process exit code without letting stderr escape as an exception.
  $previousErrorAction = $ErrorActionPreference
  try {
    $ErrorActionPreference = "Continue"
    $null = & $Executable @Arguments 2>$null
    $exitCode = $LASTEXITCODE
  } catch {
    $exitCode = 1
  } finally {
    $ErrorActionPreference = $previousErrorAction
  }
  return [int]$exitCode
}

function Invoke-FactoryTestPipeline {
  param([string[]]$Arguments, [string]$LogPath)
  # Windows PowerShell 5.1 can surface native stderr as a terminating error
  # when Stop is active. Keep it in the TAP log and trust the process exit code.
  $previousErrorAction = $ErrorActionPreference
  try {
    $ErrorActionPreference = "Continue"
    & $script:NodeExe @Arguments 2>&1 | Tee-Object -FilePath $LogPath | Out-Host
    $exitCode = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $previousErrorAction
  }
  return [int]$exitCode
}

function Assert-FactoryAgentTaskIdentity {
  param([object]$Candidate, [string]$ExpectedTaskId)
  if ($null -eq $Candidate -or $null -eq $Candidate.Value -or
      $null -eq $Candidate.Value.task -or
      [string]$Candidate.Value.task.id -cne $ExpectedTaskId) {
    throw "Ollama run-once response did not identify the submitted task."
  }
}

function Test-FactoryAgentRunSuccess {
  param([object]$Candidate, [string]$ExpectedTaskId)
  if ($null -eq $Candidate -or $Candidate.ExitCode -ne 0 -or
      $null -eq $Candidate.Value -or $null -eq $Candidate.Value.task -or
      [string]$Candidate.Value.task.id -cne $ExpectedTaskId) {
    return $false
  }
  return ($Candidate.Value.claimed -eq $true -and
    $Candidate.Value.completed -eq $true -and
    $Candidate.Value.task.status -ceq "succeeded" -and
    $Candidate.Value.publication.state -ceq "deferred_local_only")
}

function Test-FactoryProcessGuards {
  $previousNodeExe = $script:NodeExe
  $previousCliPath = $script:CliPath
  $testRoot = Join-Path $script:TempRoot "native-process-guards"
  New-Item -ItemType Directory -Path $testRoot -Force | Out-Null
  try {
    $cmd = Get-Command cmd.exe -ErrorAction Stop
    $script:NodeExe = $cmd.Source
    $script:CliPath = "/c"

    $jsonSuccessPath = Join-Path $testRoot "json-success.cmd"
    $jsonSuccess = @'
@echo off
echo {"ok":true}
1>&2 echo diagnostic stderr
exit /b 0
'@
    [System.IO.File]::WriteAllText($jsonSuccessPath, $jsonSuccess.Trim() + [Environment]::NewLine, [System.Text.Encoding]::ASCII)
    $good = Invoke-FactoryJson @($jsonSuccessPath) -AllowFailure
    if ($good.ExitCode -ne 0 -or $good.Value.ok -ne $true -or $good.Stderr -notmatch "diagnostic stderr") {
      throw "Valid JSON with diagnostic stderr and exit 0 was not preserved."
    }

    $jsonFailurePath = Join-Path $testRoot "json-success-nonzero.cmd"
    $jsonFailure = @'
@echo off
echo {"claimed":true,"completed":true,"task":{"id":"expected-task","status":"succeeded"},"publication":{"state":"deferred_local_only"}}
1>&2 echo diagnostic stderr
exit /b 1
'@
    [System.IO.File]::WriteAllText($jsonFailurePath, $jsonFailure.Trim() + [Environment]::NewLine, [System.Text.Encoding]::ASCII)
    $bad = Invoke-FactoryJson @($jsonFailurePath) -AllowFailure
    if ($bad.ExitCode -ne 1 -or (Test-FactoryAgentRunSuccess -Candidate $bad -ExpectedTaskId "expected-task")) {
      throw "Success-looking JSON with a nonzero native exit code was accepted."
    }
    $strictRejected = $false
    try {
      $null = Invoke-FactoryJson @($jsonFailurePath)
    } catch {
      $strictRejected = $true
    }
    if (-not $strictRejected) {
      throw "The strict Factory CLI wrapper did not reject a nonzero native exit code."
    }

    $goodCandidate = [pscustomobject]@{ ExitCode = 0; Value = $bad.Value }
    if (-not (Test-FactoryAgentRunSuccess -Candidate $goodCandidate -ExpectedTaskId "expected-task")) {
      throw "A valid same-task exit-0 success result was rejected."
    }
    $wrongValue = [pscustomobject]@{
      claimed = $true
      completed = $true
      task = [pscustomobject]@{ id = "different-task"; status = "retry_wait" }
      publication = [pscustomobject]@{ state = "deferred_local_only" }
    }
    $wrongCandidate = [pscustomobject]@{ ExitCode = 0; Value = $wrongValue }
    $wrongRejected = $false
    try {
      Assert-FactoryAgentTaskIdentity -Candidate $wrongCandidate -ExpectedTaskId "expected-task"
    } catch {
      $wrongRejected = $true
    }
    if (-not $wrongRejected -or (Test-FactoryAgentRunSuccess -Candidate $wrongCandidate -ExpectedTaskId "expected-task")) {
      throw "A response for a different task was not rejected before retry classification."
    }

    $tapSuccessPath = Join-Path $testRoot "tap-warning-success.cmd"
    $tapSuccess = @'
@echo off
echo TAP version 13
1>&2 echo Native TAP stderr warning
echo # tests 1
echo # pass 1
echo # fail 0
exit /b 0
'@
    [System.IO.File]::WriteAllText($tapSuccessPath, $tapSuccess.Trim() + [Environment]::NewLine, [System.Text.Encoding]::ASCII)
    $tapSuccessLog = Join-Path $testRoot "tap-warning-success.log"
    $tapSuccessExit = Invoke-FactoryTestPipeline -Arguments @("/c", $tapSuccessPath) -LogPath $tapSuccessLog
    $tapSuccessText = [System.IO.File]::ReadAllText($tapSuccessLog)
    if ($tapSuccessExit -ne 0 -or $tapSuccessText -notmatch "Native TAP stderr warning") {
      throw "Native TAP stderr warning with exit 0 was not captured without changing success."
    }

    $tapFailurePath = Join-Path $testRoot "tap-warning-failure.cmd"
    $tapFailure = @'
@echo off
echo TAP version 13
1>&2 echo Native TAP stderr warning
echo # tests 1
echo # pass 0
echo # fail 1
exit /b 1
'@
    [System.IO.File]::WriteAllText($tapFailurePath, $tapFailure.Trim() + [Environment]::NewLine, [System.Text.Encoding]::ASCII)
    $tapFailureLog = Join-Path $testRoot "tap-warning-failure.log"
    $tapFailureExit = Invoke-FactoryTestPipeline -Arguments @("/c", $tapFailurePath) -LogPath $tapFailureLog
    $tapFailureText = [System.IO.File]::ReadAllText($tapFailureLog)
    if ($tapFailureExit -ne 1 -or $tapFailureText -notmatch "Native TAP stderr warning") {
      throw "Native TAP stderr warning with exit 1 was not captured with the failure preserved."
    }

    $ghAuthFailurePath = Join-Path $testRoot "gh-auth-failure.cmd"
    $ghAuthFailure = @'
@echo off
1>&2 echo You are not logged into any GitHub hosts.
exit /b 1
'@
    [System.IO.File]::WriteAllText($ghAuthFailurePath, $ghAuthFailure.Trim() + [Environment]::NewLine, [System.Text.Encoding]::ASCII)
    $ghAuthExit = Invoke-FactoryNativeExitCode -Executable $cmd.Source -Arguments @("/c", $ghAuthFailurePath, "auth", "status")
    if ($ghAuthExit -ne 1) { throw "Native GitHub CLI authentication failure did not preserve exit code 1." }

    $ghAuthSuccessPath = Join-Path $testRoot "gh-auth-success.cmd"
    [System.IO.File]::WriteAllText($ghAuthSuccessPath, "@echo off`r`nexit /b 0`r`n", [System.Text.Encoding]::ASCII)
    $ghAuthExit = Invoke-FactoryNativeExitCode -Executable $cmd.Source -Arguments @("/c", $ghAuthSuccessPath, "auth", "status")
    if ($ghAuthExit -ne 0) { throw "Native GitHub CLI authentication success did not preserve exit code 0." }
  } finally {
    $script:NodeExe = $previousNodeExe
    $script:CliPath = $previousCliPath
  }
}

Write-Host ""
Write-Host "GCAN Factory Worker - one-click Windows validation"
Write-Host ("Repository: " + $script:RepoRoot)
Write-Host ""

try {
  if ($env:OS -ne "Windows_NT") {
    Add-Check "Windows host" "FAIL" "This launcher must run on Windows."
  } else {
    Add-Check "Windows host" "PASS" "Windows PowerShell execution environment detected."
  }

  if ($env:OS -eq "Windows_NT") {
    try {
      Test-FactoryProcessGuards
      Add-Check "Windows PowerShell native process guards" "PASS" "JSON and TAP stderr/exit-code handling, task identity, and GitHub CLI authentication exit-code capture passed."
    } catch {
      Add-Check "Windows PowerShell native process guards" "FAIL" $_.Exception.Message
    }
  }

  $nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $nodeCommand) { $nodeCommand = Get-Command node -ErrorAction SilentlyContinue }
  if (-not $nodeCommand) {
    Add-Check "Node.js runtime" "BLOCKED" "Node.js 22 or later is not on PATH."
  } else {
    $script:NodeExe = $nodeCommand.Source
    $nodeVersion = (& $script:NodeExe --version 2>&1 | Out-String).Trim()
    $versionParts = $nodeVersion.TrimStart("v").Split(".")
    $major = 0
    $minor = 0
    if ($versionParts.Count -ge 2) {
      [void][int]::TryParse($versionParts[0], [ref]$major)
      [void][int]::TryParse($versionParts[1], [ref]$minor)
    }
    if ($major -gt 22 -or ($major -eq 22 -and $minor -ge 13)) {
      $script:NodeReady = $true
      Add-Check "Node.js runtime" "PASS" ($nodeVersion + " detected.")
    } else {
      Add-Check "Node.js runtime" "FAIL" ("Node.js 22.13 or later is required; found " + $nodeVersion + ".")
    }
  }

  $git = Get-Command git.exe -ErrorAction SilentlyContinue
  if (-not $git) { $git = Get-Command git -ErrorAction SilentlyContinue }
  if ($git) {
    $branch = (& $git.Source -C $script:RepoRoot branch --show-current 2>$null | Out-String).Trim()
    if ([string]::IsNullOrWhiteSpace($branch)) {
      if (-not [string]::IsNullOrWhiteSpace($env:GITHUB_HEAD_REF)) { $branch = $env:GITHUB_HEAD_REF }
      elseif (-not [string]::IsNullOrWhiteSpace($env:GITHUB_REF_NAME)) { $branch = $env:GITHUB_REF_NAME }
    }
    $remote = (& $git.Source -C $script:RepoRoot remote get-url origin 2>$null | Out-String).Trim()
    if ($LASTEXITCODE -eq 0 -and $remote -match "github\.com[:/]X84657465/global-citizen-ai-network(?:\.git)?$") {
      $repoHead = (& $git.Source -C $script:RepoRoot rev-parse --verify HEAD 2>$null | Out-String).Trim()
      if ($LASTEXITCODE -ne 0 -or $repoHead -notmatch "^[0-9a-f]{40}$") {
        Add-Check "GCAN repository" "FAIL" "The exact checked-out Git revision could not be verified."
      } else {
        $repoVerified = $true
        Add-Check "GCAN repository" "PASS" ("Correct repository; branch " + $branch + "; HEAD " + $repoHead + ".")
      }
    } else {
      Add-Check "GCAN repository" "FAIL" "The launcher is not running inside X84657465/global-citizen-ai-network."
    }
  } else {
    Add-Check "GCAN repository" "BLOCKED" "Git is not installed or not on PATH."
  }

  $gh = Get-Command gh.exe -ErrorAction SilentlyContinue
  if (-not $gh) { $gh = Get-Command gh -ErrorAction SilentlyContinue }
  if ($gh) {
    $ghExitCode = Invoke-FactoryNativeExitCode -Executable $gh.Source -Arguments @("auth", "status")
    if ($ghExitCode -eq 0) {
      Add-Check "GitHub CLI authentication" "PASS" "GitHub CLI has an authenticated account; no token is displayed or written to the report."
    } else {
      Add-Check "GitHub CLI authentication" "BLOCKED" "GitHub CLI is installed but is not authenticated."
    }
  } else {
    Add-Check "GitHub CLI authentication" "BLOCKED" "GitHub CLI is not installed; local Issue intake remains disabled regardless."
  }

  $unitTestsPassed = $false
  if ($script:NodeReady -and -not $SkipUnitTests) {
    $testFiles = @(
      "tests/agent-factory-local-queue.test.mjs",
      "tests/agent-factory-local-queue-regression.test.mjs",
      "tests/agent-factory-local-queue-multiprocess.test.mjs",
      "tests/agent-factory-local-adapter.test.mjs",
      "tests/agent-factory-local-cli.test.mjs",
      "tests/agent-factory-local-worker.test.mjs",
      "tests/agent-factory-local-publisher.test.mjs",
      "tests/agent-factory-local-spool.test.mjs",
      "tests/agent-factory-local-issue-intake.test.mjs",
      "tests/agent-factory-issue-intake-reservation.test.mjs",
      "tests/agent-factory-cross-executor-coordinator.test.mjs",
      "tests/agent-factory-trusted-oracle.test.mjs",
      "tests/agent-factory-local-supervisor.test.mjs",
      "tests/agent-factory-publication-fencing.test.mjs",
      "tests/factory-local-loop-workflow-policy.test.mjs",
      "tests/ci-trigger-policy.test.mjs"
    )
    $missing = @($testFiles | Where-Object { -not (Test-Path (Join-Path $script:RepoRoot $_)) })
    if ($missing.Count -gt 0) {
      Add-Check "Factory regression suite" "FAIL" ("Missing test files: " + ($missing -join ", "))
    } else {
      $testLog = Join-Path $evidenceRoot "factory-regression.tap.log"
      Push-Location $script:RepoRoot
      try {
        $testExit = Invoke-FactoryTestPipeline -Arguments (@("--test") + $testFiles) -LogPath $testLog
      } finally { Pop-Location }
      if ($testExit -eq 0) {
        $unitTestsPassed = $true
        Add-Check "Factory regression suite" "PASS" ("All selected regression tests passed. Log: " + $testLog)
      } else {
        Add-Check "Factory regression suite" "FAIL" ("Node test exit code " + $testExit + ". Log: " + $testLog)
      }
    }
  } elseif ($SkipUnitTests) {
    Add-Check "Factory regression suite" "NOT RUN" "Skipped by caller."
  } else {
    Add-Check "Factory regression suite" "BLOCKED" "Node.js 22.13 or later is unavailable."
  }

  $localQueuePassed = $false
  $supervisorPassed = $false
  $aiPassed = $false
  if ($script:NodeReady -and (Test-Path -LiteralPath $script:CliPath)) {
    $env:GCAN_FACTORY_DB = Join-Path $tempRoot "queue-smoke.sqlite"
    $env:GCAN_FACTORY_COORDINATOR_URL = ""
    $env:GCAN_FACTORY_COORDINATOR_ANON_KEY = ""
    $env:GCAN_FACTORY_SPOOL_DIR = ""
    $env:GCAN_FACTORY_REPOSITORY = "X84657465/global-citizen-ai-network"
    $env:GCAN_FACTORY_BASE_BRANCH = $branch
    try {
      $queued = (Invoke-FactoryJson @("task", "add", "--title", "One-click SQLite persistence check")).Value
      $run = (Invoke-FactoryJson @("run-once")).Value
      $rows = (Invoke-FactoryJson @("status")).Value
      $restored = @($rows | Where-Object { $_.id -eq $queued.task.id } | Select-Object -First 1)
      $events = (Invoke-FactoryJson @("logs", [string]$queued.task.id)).Value
      $successEvents = @($events | Where-Object { $_.event_type -eq "task_succeeded" })
      if (-not $queued.accepted -or -not $run.claimed -or -not $run.completed -or
          $run.task.status -ne "succeeded" -or $restored.Count -ne 1 -or
          $restored[0].status -ne "succeeded" -or $restored[0].result.exit_code -ne 0 -or
          $successEvents.Count -lt 1) {
        throw "SQLite queue execution or close/reopen evidence did not match the success contract."
      }
      $localQueuePassed = $true
      Add-Check "SQLite queue and result persistence" "PASS" ("Task " + $queued.task.id + " completed; status and task_succeeded event survived CLI reopen.")
    } catch {
      Add-Check "SQLite queue and result persistence" "FAIL" $_.Exception.Message
    }

    try {
      $env:GCAN_FACTORY_DB = Join-Path $tempRoot "supervisor-test.sqlite"
      $supervisorLog = Join-Path $evidenceRoot "supervisor-recovery.tap.log"
      Push-Location $script:RepoRoot
      try {
        $supervisorExit = Invoke-FactoryTestPipeline -Arguments @("--test", "tests/agent-factory-local-supervisor.test.mjs") -LogPath $supervisorLog
      } finally { Pop-Location }
      if ($supervisorExit -ne 0) {
        throw ("Windows supervisor restart test failed with exit code " + $supervisorExit + ". Log: " + $supervisorLog)
      }
      $supervisorPassed = $true
      Add-Check "Worker crash auto-recovery" "PASS" ("Windows-specific supervisor test killed the Worker process, observed a new Worker PID, and verified SQLite task recovery. Log: " + $supervisorLog)
    } catch {
      Add-Check "Worker crash auto-recovery" "FAIL" $_.Exception.Message
    }
  } else {
    Add-Check "SQLite queue and result persistence" "BLOCKED" "Factory CLI is missing, or Node.js 22.13 or later is unavailable."
    Add-Check "Worker crash auto-recovery" "BLOCKED" "Factory CLI is missing, or Node.js 22.13 or later is unavailable."
  }

  if ($SkipAI) {
    Add-Check "Ollama AI + isolated tests + Trusted Oracle" "NOT RUN" "Skipped by caller."
  } else {
    $dockerCommand = Get-Command docker.exe -ErrorAction SilentlyContinue
    if (-not $dockerCommand) { $dockerCommand = Get-Command docker -ErrorAction SilentlyContinue }
    $dockerReady = $false
    if ($dockerCommand) {
      & $dockerCommand.Source info *> $null
      $dockerReady = ($LASTEXITCODE -eq 0)
      if ($dockerReady) {
        $pinnedImage = "node@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a"
        & $dockerCommand.Source image inspect $pinnedImage *> $null
        $dockerReady = ($LASTEXITCODE -eq 0)
      }
    }

    $ollamaReady = $false
    try {
      $tags = Invoke-RestMethod -Uri "http://127.0.0.1:11434/api/tags" -TimeoutSec 5
      $ollamaModels = @($tags.models | Where-Object { $_.name })
      $ollamaReady = ($ollamaModels.Count -gt 0)
      if ($ollamaReady -and $env:GCAN_OLLAMA_MODEL) {
        $ollamaReady = (@($ollamaModels | Where-Object { $_.name -eq $env:GCAN_OLLAMA_MODEL }).Count -gt 0)
      }
    } catch { $ollamaReady = $false }

    if (-not $dockerReady -or -not $ollamaReady) {
      $reasons = @()
      if (-not $dockerReady) { $reasons += "Docker daemon or pinned offline Node image unavailable" }
      if (-not $ollamaReady) { $reasons += "Ollama at 127.0.0.1:11434 has no usable local model" }
      Add-Check "Ollama AI + isolated tests + Trusted Oracle" "BLOCKED" ($reasons -join "; ")
    } elseif (-not $script:NodeReady) {
      Add-Check "Ollama AI + isolated tests + Trusted Oracle" "BLOCKED" "Node.js 22.13 or later is unavailable."
    } else {
      try {
        $env:GCAN_FACTORY_DB = Join-Path $tempRoot "agent-e2e.sqlite"
        $env:GCAN_FACTORY_COORDINATOR_URL = ""
        $env:GCAN_FACTORY_COORDINATOR_ANON_KEY = ""
        $env:GCAN_FACTORY_SPOOL_DIR = ""
        $env:GCAN_FACTORY_SANDBOX_TESTS = "1"
        if ([string]::IsNullOrWhiteSpace($env:OLLAMA_BASE_URL)) { $env:OLLAMA_BASE_URL = "http://127.0.0.1:11434" }

        $agentTaskPath = Join-Path $tempRoot "agent-task.json"
        $agentTask = [ordered]@{
          schema_version = 1
          title = "One-click real Ollama Factory acceptance test"
          goal = "Create exactly one self-contained Node.js test file at tests/factory-local-loop-e2e.generated.test.mjs. Import test from node:test and assert from node:assert/strict. In that same file export exactly this function: export function normalizeInput(value) { return String(value ?? '').trim().toLowerCase(); }. Add one test that calls normalizeInput('  GCAN Factory  ') and asserts the result equals 'gcan factory'. The exported function and test must both be in the generated file. Use the exact identifier normalizeInput everywhere. Do not import project files, use filesystem/network/process APIs, or require dependencies."
          allowed_paths = @("tests/factory-local-loop-e2e.generated.test.mjs")
          acceptance_criteria = @(
            "Add exactly one new file at tests/factory-local-loop-e2e.generated.test.mjs.",
            "Use node:test and node:assert/strict with at least one real assertion.",
            "The generated file must export function normalizeInput(value) and the test must call that exact exported identifier.",
            "The test must assert normalizeInput('  GCAN Factory  ') equals 'gcan factory'.",
            "The generated test must pass under the pinned network-disabled Node sandbox."
          )
          explicit_exclusions = @(
            "Do not modify any existing repository file.",
            "Do not execute shell commands, access the network, read environment variables, or access secrets.",
            "Do not install packages or import project modules.",
            "Do not create, modify, or delete files outside the one allowlisted test path."
          )
        }
        [System.IO.File]::WriteAllText($agentTaskPath, ($agentTask | ConvertTo-Json -Depth 8), [System.Text.UTF8Encoding]::new($false))
        $agentTaskResult = (Invoke-FactoryJson @("task", "add-agent", "--file", $agentTaskPath, "--oracle-file", "tests/factory-local-loop-e2e-oracle.test.mjs", "--repository", "X84657465/global-citizen-ai-network", "--base-branch", $branch)).Value
        if (-not $agentTaskResult.queued -or -not $agentTaskResult.task.id) {
          throw "The real Ollama agent task was not durably queued."
        }

        $agentRun = $null
        for ($attempt = 1; $attempt -le 3; $attempt++) {
          $candidate = Invoke-FactoryJson @("run-once") -AllowFailure
          Assert-FactoryAgentTaskIdentity -Candidate $candidate -ExpectedTaskId $agentTaskResult.task.id
          if (Test-FactoryAgentRunSuccess -Candidate $candidate -ExpectedTaskId $agentTaskResult.task.id) {
            $agentRun = $candidate.Value
            break
          }
          if ($candidate.Value.failure_scope -eq "system" -or
              $candidate.Value.task.status -ne "retry_wait" -or $attempt -eq 3) {
            break
          }
          Start-Sleep -Seconds 6
        }
        if (-not $agentRun) {
          throw "Ollama agent task did not reach ACCEPTED within the bounded three-attempt policy."
        }

        $result = $agentRun.task.result
        if ($result.outcome -ne "accepted" -or $result.acceptance_status -ne "ACCEPTED" -or
            $result.generated_code_executed -ne $true -or
            $result.test_execution -ne "GENERATED_TESTS_AND_TRUSTED_ORACLE_PASSED_IN_SEPARATE_NETWORK_DISABLED_RUNS" -or
            $result.scratch_evidence.sandbox_evidence.exit_code -ne 0 -or
            $result.scratch_evidence.sandbox_evidence.passed_tests -lt 1 -or
            $result.acceptance_evidence.valid -ne $true -or
            $result.acceptance_evidence.exit_code -ne 0 -or
            $result.acceptance_evidence.passed_tests -lt 1 -or
            $result.acceptance_evidence.contract_sha256 -ne $agentTaskResult.trusted_oracle_contract.contract_sha256 -or
            -not $result.plan_artifact.model -or -not $result.patch_artifact.model) {
          throw "Generated tests or independent Trusted Oracle evidence is incomplete."
        }

        $restoredRows = (Invoke-FactoryJson @("status")).Value
        $restoredAgent = @($restoredRows | Where-Object { $_.id -eq $agentTaskResult.task.id } | Select-Object -First 1)
        if ($restoredAgent.Count -ne 1 -or $restoredAgent[0].status -ne "succeeded" -or
            $restoredAgent[0].result.acceptance_status -ne "ACCEPTED" -or
            $restoredAgent[0].result.acceptance_evidence.contract_sha256 -ne $result.acceptance_evidence.contract_sha256) {
          throw "Accepted Ollama and Trusted Oracle evidence did not survive SQLite reopen."
        }
        $agentEvents = (Invoke-FactoryJson @("logs", [string]$agentTaskResult.task.id)).Value
        if (@($agentEvents | Where-Object { $_.event_type -eq "task_succeeded" }).Count -lt 1) {
          throw "Accepted Ollama task success event was not persisted."
        }
        $aiPassed = $true
        Add-Check "Ollama AI + isolated tests + Trusted Oracle" "PASS" ("Model " + $result.plan_artifact.model + " generated code; sandbox tests and Trusted Oracle passed; SQLite evidence reopened.")
      } catch {
        Add-Check "Ollama AI + isolated tests + Trusted Oracle" "FAIL" $_.Exception.Message
      }
    }
  }

  $intakePath = Join-Path $script:RepoRoot "lib\agent-factory-local-issue-intake.mjs"
  if (Test-Path -LiteralPath $intakePath) {
    $intakeSource = Get-Content -LiteralPath $intakePath -Raw
    if ($intakeSource.Contains("GitHub Issue intake remains disabled until")) {
      Add-Check "Automatic GitHub Issue intake" "BLOCKED" "The current Factory code intentionally keeps Issue intake fail-closed pending independently accepted shared coordinator recovery. This test does not bypass that guard."
    } else {
      Add-Check "Automatic GitHub Issue intake" "NOT RUN" "No live Issue was claimed by this local diagnostic."
    }
  } else {
    Add-Check "Automatic GitHub Issue intake" "BLOCKED" "Issue intake source was not found."
  }

  $coordinatorPath = Join-Path $script:RepoRoot "lib\agent-factory-cross-executor-coordinator.mjs"
  if (Test-Path -LiteralPath $coordinatorPath) {
    $coordinatorSource = Get-Content -LiteralPath $coordinatorPath -Raw
    if ($coordinatorSource.Contains("ACTIONS_ID_TOKEN_REQUEST_URL") -and $coordinatorSource.Contains("ACTIONS_ID_TOKEN_REQUEST_TOKEN")) {
      Add-Check "Draft PR publication" "BLOCKED" "Remote publication currently requires a GitHub Actions OIDC identity and shared coordinator lease. A local desktop process cannot safely impersonate that identity."
    } else {
      Add-Check "Draft PR publication" "NOT RUN" "No real Draft PR was created by this diagnostic."
    }
  } else {
    Add-Check "Draft PR publication" "BLOCKED" "Cross-executor coordinator source was not found."
  }

  if ($aiPassed) {
    Add-Check "Trusted Oracle technical QA" "PASS" "Independent Trusted Oracle ran in a separate network-disabled sandbox and its evidence was persisted."
  } else {
    Add-Check "Trusted Oracle technical QA" "BLOCKED" "A real Ollama task and separate Trusted Oracle run were not verified."
  }
  Add-Check "GPT3 independent formal review" "PENDING" "A local test cannot impersonate the separate reviewer; formal APPROVED review on the exact PR HEAD is still required."

  if ($unitTestsPassed -and $localQueuePassed -and $supervisorPassed) {
    Add-Check "Failure retry and durable recovery" "PASS" "Regression suite, Windows worker restart, SQLite read-back and persisted task events passed."
  } else {
    Add-Check "Failure retry and durable recovery" "BLOCKED" "Required regression, crash-recovery or SQLite persistence evidence is incomplete."
  }

  if ($InstallStartup -and -not $NoInstall) {
    # Installing a resident process is a separate gate from testing it.
    if (-not $CI -and $repoVerified -and -not [string]::IsNullOrWhiteSpace($branch) -and
        $script:NodeReady -and $unitTestsPassed -and $localQueuePassed -and
        $supervisorPassed -and $aiPassed -and $script:failedCount -eq 0) {
      try {
        $startupScript = Join-Path $script:RepoRoot "scripts\windows\Start-FactoryWorker.ps1"
        $powershellExe = (Get-Command powershell.exe -ErrorAction Stop).Source
        $userName = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
        $taskName = "GCAN Factory Worker"
        $actionArgs = '-NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $startupScript + '"'
        $action = New-ScheduledTaskAction -Execute $powershellExe -Argument $actionArgs -WorkingDirectory $script:RepoRoot
        $trigger = New-ScheduledTaskTrigger -AtLogOn -User $userName
        $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
        Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Description "Starts and supervises the GCAN local Factory Worker at user logon." -User $userName -LogonType Interactive -RunLevel Limited -Force | Out-Null
        Start-ScheduledTask -TaskName $taskName
        Start-Sleep -Seconds 3
        $scheduled = Get-ScheduledTask -TaskName $taskName -ErrorAction Stop
        if ($scheduled.State -ne "Running") {
          throw ("Scheduled Task did not remain running; state=" + $scheduled.State)
        }
        Add-Check "Windows logon startup and resident supervisor" "PASS" "Per-user Scheduled Task is installed and running. It starts at logon, ignores duplicate starts, and restarts after process failure."
      } catch {
        Add-Check "Windows logon startup and resident supervisor" "FAIL" $_.Exception.Message
      }
    } else {
      Add-Check "Windows logon startup and resident supervisor" "BLOCKED" "Verified repository, complete regression, SQLite read-back, Windows crash recovery and real Ollama/Oracle tests must all pass before persistent startup is installed. CI never installs startup."
    }
  } elseif ($NoInstall) {
    Add-Check "Windows logon startup and resident supervisor" "NOT RUN" "Startup installation disabled by caller."
  } else {
    Add-Check "Windows logon startup and resident supervisor" "NOT RUN" "Run the root one-click launcher to install the per-user startup task."
  }
}
catch {
  Add-Check "One-click test harness" "FAIL" $_.Exception.Message
}
finally {
  $overall = if ($script:failedCount -gt 0) { "FAIL" } elseif ($script:blockedCount -gt 0) { "PARTIAL" } else { "PASS" }
  $completedAt = (Get-Date).ToUniversalTime().ToString("o")
  $script:reportLines += ""
  $script:reportLines += ("OVERALL: " + $overall + " | PASS " + $script:passedCount + " | BLOCKED/PENDING/NOT RUN " + $script:blockedCount + " | FAIL " + $script:failedCount)
  $script:reportLines += ("Started: " + $startedAt)
  $script:reportLines += ("Completed: " + $completedAt)
  $script:reportLines += ("Repository: X84657465/global-citizen-ai-network")
  $script:reportLines += ("Branch: " + $branch)
  $script:reportLines += ("HEAD: " + $repoHead)
  if (-not $CI) { $script:reportLines += ("Retained test logs: " + $evidenceRoot) }
  try {
    [System.IO.File]::WriteAllLines($reportPath, [string[]]$script:reportLines, [System.Text.UTF8Encoding]::new($false))
    [System.IO.File]::WriteAllLines($latestPath, [string[]]$script:reportLines, [System.Text.UTF8Encoding]::new($false))
  } catch {
    Write-Host ("Could not write report file: " + $_.Exception.Message)
    $script:failedCount++
    $overall = "FAIL"
  }
  Write-Host ""
  Write-Host ("OVERALL: " + $overall + " | PASS " + $script:passedCount + " | BLOCKED/PENDING/NOT RUN " + $script:blockedCount + " | FAIL " + $script:failedCount)
  Write-Host ("Report: " + $reportPath)
  Write-Host ""
  if (Test-Path -LiteralPath $tempRoot) {
    Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
}

if ($script:failedCount -gt 0) { exit 1 }
if ($CI) { exit 0 }
if ($script:blockedCount -gt 0) { exit 2 }
exit 0
