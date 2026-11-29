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
$script:SupervisorPath = Join-Path $script:RepoRoot "scripts\factory-local-supervisor.mjs"
$script:NodeExe = $null
$script:NodeReady = $false
$script:Checks = @()
$startedAt = (Get-Date).ToUniversalTime().ToString("o")
$branch = ""
$localRoot = Join-Path $env:LOCALAPPDATA "GCAN\Factory"
$reportRoot = Join-Path $localRoot "reports"
New-Item -ItemType Directory -Path $reportRoot -Force | Out-Null
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$reportPath = Join-Path $reportRoot ("one-click-test-" + $stamp + ".json")
$latestPath = Join-Path $reportRoot "latest-one-click-test.json"
$tempRoot = Join-Path $env:TEMP ("gcan-factory-one-click-" + [guid]::NewGuid().ToString("N"))
$script:TempRoot = $tempRoot
New-Item -ItemType Directory -Path $tempRoot -Force | Out-Null
$originalEnv = @{}
$envNames = @(
  "GCAN_FACTORY_DB", "GCAN_FACTORY_COORDINATOR_URL", "GCAN_FACTORY_COORDINATOR_ANON_KEY",
  "GCAN_FACTORY_SPOOL_DIR", "GCAN_FACTORY_REPOSITORY", "GCAN_FACTORY_BASE_BRANCH",
  "GCAN_FACTORY_SANDBOX_TESTS", "GCAN_OLLAMA_MODEL", "OLLAMA_BASE_URL",
  "GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT", "GITHUB_REPOSITORY",
  "ACTIONS_ID_TOKEN_REQUEST_URL", "ACTIONS_ID_TOKEN_REQUEST_TOKEN"
)
foreach ($name in $envNames) { $originalEnv[$name] = [Environment]::GetEnvironmentVariable($name, "Process") }

function Add-Check {
  param([string]$Name, [string]$Status, [string]$Detail)
  $item = [pscustomobject]@{
    name = $Name
    status = $Status
    detail = $Detail
    checked_at = (Get-Date).ToUniversalTime().ToString("o")
  }
  $script:Checks += $item
  Write-Host ("[" + $Status + "] " + $Name + " - " + $Detail)
}

function Invoke-FactoryJson {
  param([string[]]$Arguments, [switch]$AllowFailure)
   $stderrPath = Join-Path $script:TempRoot ("cli-stderr-" + [guid]::NewGuid().ToString("N") + ".log")
  $output = & $script:NodeExe $script:CliPath @Arguments 2> $stderrPath
  $exitCode = $LASTEXITCODE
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
  return [pscustomobject]@{ Value = $value; ExitCode = $exitCode; Raw = $raw }
}

function Read-FactoryEvents {
  param([string]$Path)
  $items = @()
  if (Test-Path -LiteralPath $Path) {
    foreach ($line in (Get-Content -LiteralPath $Path -ErrorAction SilentlyContinue)) {
      try {
        $items += (ConvertFrom-Json -InputObject $line -ErrorAction Stop)
      } catch { }
    }
  }
  return $items
}

function Wait-FactoryEvent {
  param([string]$Path, [scriptblock]$Predicate, [int]$TimeoutSeconds = 30)
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  do {
    foreach ($entry in (Read-FactoryEvents -Path $Path)) {
      if (& $Predicate $entry) { return $entry }
    }
    Start-Sleep -Milliseconds 250
  } while ((Get-Date) -lt $deadline)
  $tail = ""
  if (Test-Path -LiteralPath $Path) {
    $tail = (Get-Content -LiteralPath $Path -Tail 30 -ErrorAction SilentlyContinue | Out-String)
  }
  throw ("Timed out waiting for Worker event. Log: " + $Path + [Environment]::NewLine + $tail)
}

function Stop-ProcessTree {
  param([int]$ProcessId)
  if ($ProcessId -gt 0) {
    $taskkill = Join-Path $env:SystemRoot "System32\taskkill.exe"
    & $taskkill /PID $ProcessId /T /F 2>$null | Out-Null
  }
}

function Restore-TestEnvironment {
  foreach ($name in $envNames) {
    try {
      if ($null -eq $originalEnv[$name]) { Remove-Item -Path ("Env:" + $name) -ErrorAction SilentlyContinue }
      else { Set-Item -Path ("Env:" + $name) -Value ([string]$originalEnv[$name]) }
    } catch { Write-Host ("Could not restore process environment variable " + $name + ".") }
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
    $remote = (& $git.Source -C $script:RepoRoot remote get-url origin 2>$null | Out-String).Trim()
    if ($LASTEXITCODE -eq 0 -and $remote -match "github\.com[:/]X84657465/global-citizen-ai-network(?:\.git)?$") {
      Add-Check "GCAN repository" "PASS" ("Correct repository; branch " + $branch + ".")
    } else {
      Add-Check "GCAN repository" "FAIL" "The launcher is not running inside X84657465/global-citizen-ai-network."
    }
  } else {
    Add-Check "GCAN repository" "BLOCKED" "Git is not installed or not on PATH."
  }

  $gh = Get-Command gh.exe -ErrorAction SilentlyContinue
  if (-not $gh) { $gh = Get-Command gh -ErrorAction SilentlyContinue }
  if ($gh) {
    & $gh.Source auth status *> $null
    if ($LASTEXITCODE -eq 0) {
      Add-Check "GitHub CLI authentication" "PASS" "GitHub CLI has an authenticated account; no token is displayed or written to the report."
    } else {
      Add-Check "GitHub CLI authentication" "BLOCKED" "GitHub CLI is installed but is not authenticated."
    }
  } else {
    Add-Check "GitHub CLI authentication" "BLOCKED" "GitHub CLI is not installed; local Issue intake remains disabled regardless."
  }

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
      $testLog = Join-Path $tempRoot "factory-regression.tap.log"
      Push-Location $script:RepoRoot
      try {
        & $script:NodeExe --test $testFiles 2>&1 | Tee-Object -FilePath $testLog
        $testExit = $LASTEXITCODE
      } finally { Pop-Location }
      if ($testExit -eq 0) {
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
  if ($script:NodeReady -and (Test-Path -LiteralPath $script:CliPath) -and (Test-Path -LiteralPath $script:SupervisorPath)) {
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
      if (-not $queued.accepted -or -not $run.claimed -or -not $run.completed -or
          $run.task.status -ne "succeeded" -or $restored.Count -ne 1 -or
          $restored[0].status -ne "succeeded" -or $restored[0].result.exit_code -ne 0 -or
          (@($events | Where-Object { $_.event_type -eq "task_succeeded" })).Count -lt 1) {
        throw "SQLite queue execution or close/reopen evidence did not match the success contract."
      }
      $localQueuePassed = $true
      Add-Check "SQLite queue and result persistence" "PASS" ("Task " + $queued.task.id + " completed; status and task_succeeded event survived CLI reopen.")
    } catch {
      Add-Check "SQLite queue and result persistence" "FAIL" $_.Exception.Message
    }

    $supervisorDb = Join-Path $tempRoot "supervisor-restart.sqlite"
    $env:GCAN_FACTORY_DB = $supervisorDb
    $outLog = Join-Path $tempRoot "supervisor.stdout.log"
    $errLog = Join-Path $tempRoot "supervisor.stderr.log"
    $supervisorProcess = $null
    try {
      $firstTask = (Invoke-FactoryJson @("task", "add", "--title", "Before Worker crash recovery")).Value.task
      $supervisorProcess = Start-Process -FilePath $script:NodeExe -ArgumentList ('"' + $script:SupervisorPath + '"') -WorkingDirectory $script:RepoRoot -PassThru -WindowStyle Hidden -RedirectStandardOutput $outLog -RedirectStandardError $errLog

      $firstWorker = Wait-FactoryEvent -Path $outLog -TimeoutSeconds 30 -Predicate {
        param($entry) $entry.event -eq "supervisor_worker_started"
      }
      [void](Wait-FactoryEvent -Path $outLog -TimeoutSeconds 180 -Predicate {
        param($entry) $entry.event -eq "task_finished" -and $entry.task_id -eq $firstTask.id -and $entry.status -eq "succeeded"
      })

      Stop-Process -Id ([int]$firstWorker.worker_pid) -Force -ErrorAction Stop
      [void](Wait-FactoryEvent -Path $outLog -TimeoutSeconds 30 -Predicate {
        param($entry) $entry.event -eq "supervisor_worker_exited" -and $entry.worker_pid -eq $firstWorker.worker_pid
      })
      [void](Wait-FactoryEvent -Path $outLog -TimeoutSeconds 30 -Predicate {
        param($entry) $entry.event -eq "supervisor_restart_scheduled"
      })
      $secondWorker = Wait-FactoryEvent -Path $outLog -TimeoutSeconds 45 -Predicate {
        param($entry) $entry.event -eq "supervisor_worker_started" -and $entry.worker_pid -ne $firstWorker.worker_pid
      }
      $secondTask = (Invoke-FactoryJson @("task", "add", "--title", "After Worker automatic restart")).Value.task
      [void](Wait-FactoryEvent -Path $outLog -TimeoutSeconds 180 -Predicate {
        param($entry) $entry.event -eq "task_finished" -and $entry.task_id -eq $secondTask.id -and $entry.status -eq "succeeded"
      })

      Stop-ProcessTree -ProcessId $supervisorProcess.Id
      Start-Sleep -Milliseconds 500
      $supervisorProcess.Refresh()
      if (-not $supervisorProcess.HasExited) { throw "Supervisor process tree did not stop after the crash-recovery test." }

      $rows = (Invoke-FactoryJson @("status")).Value
      $firstRow = @($rows | Where-Object { $_.id -eq $firstTask.id } | Select-Object -First 1)
      $secondRow = @($rows | Where-Object { $_.id -eq $secondTask.id } | Select-Object -First 1)
      if ($firstRow.Count -ne 1 -or $secondRow.Count -ne 1 -or
          $firstRow[0].status -ne "succeeded" -or $secondRow[0].status -ne "succeeded") {
        throw "SQLite results were not recoverable after the Worker process restart."
      }
      $supervisorPassed = $true
      Add-Check "Worker crash auto-recovery" "PASS" ("Killed worker PID " + $firstWorker.worker_pid + "; supervisor restarted PID " + $secondWorker.worker_pid + "; both task results persisted.")
    } catch {
      Add-Check "Worker crash auto-recovery" "FAIL" $_.Exception.Message
    } finally {
      if ($supervisorProcess -and -not $supervisorProcess.HasExited) {
        Stop-ProcessTree -ProcessId $supervisorProcess.Id
      }
    }
  } else {
    Add-Check "SQLite queue and result persistence" "BLOCKED" "Factory CLI or supervisor script is missing, or Node.js 22.13 or later is unavailable."
    Add-Check "Worker crash auto-recovery" "BLOCKED" "Factory CLI or supervisor script is missing, or Node.js 22.13 or later is unavailable."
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
          if ($candidate.Value.claimed -and $candidate.Value.completed -and
              $candidate.Value.task.status -eq "succeeded" -and
              $candidate.Value.publication.state -eq "deferred_local_only") {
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
        if ((@($agentEvents | Where-Object { $_.event_type -eq "task_succeeded" })).Count -lt 1) {
          throw "Accepted Ollama task success event was not persisted."
        }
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

  if ((@($Checks | Where-Object { $_.name -eq "Ollama AI + isolated tests + Trusted Oracle" -and $_.status -eq "PASS" })).Count -gt 0) {
    Add-Check "Trusted Oracle technical QA" "PASS" "Independent Trusted Oracle ran in a separate network-disabled sandbox and its evidence was persisted."
  } else {
    Add-Check "Trusted Oracle technical QA" "BLOCKED" "A real Ollama task and separate Trusted Oracle run were not verified."
  }
  Add-Check "GPT3 independent formal review" "PENDING" "A local test cannot impersonate the separate reviewer; formal APPROVED review on the exact PR HEAD is still required."

  if ((@($Checks | Where-Object { $_.name -eq "Factory regression suite" -and $_.status -eq "PASS" })).Count -gt 0 -and $localQueuePassed -and $supervisorPassed) {
    Add-Check "Failure retry and durable recovery" "PASS" "Regression suite, worker restart, SQLite read-back and persisted task events passed."
  } else {
    Add-Check "Failure retry and durable recovery" "BLOCKED" "Required regression, crash-recovery or SQLite persistence evidence is incomplete."
  }

  if ($InstallStartup -and -not $NoInstall) {
    if ($supervisorPassed -and $script:NodeReady) {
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
      Add-Check "Windows logon startup and resident supervisor" "BLOCKED" "Crash-recovery validation must pass before persistent startup is installed."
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
  Restore-TestEnvironment
  $completedAt = (Get-Date).ToUniversalTime().ToString("o")
  $failed = @($Checks | Where-Object { $_.status -eq "FAIL" }).Count
  $blocked = @($Checks | Where-Object { $_.status -in @("BLOCKED", "PENDING", "NOT RUN") }).Count
  $passed = @($Checks | Where-Object { $_.status -eq "PASS" }).Count
  $overall = if ($failed -gt 0) { "FAIL" } elseif ($blocked -gt 0) { "PARTIAL" } else { "PASS" }
  $report = [ordered]@{
    schema_version = 1
    title = "GCAN Factory Worker One-Click Test"
    overall = $overall
    started_at = $startedAt
    completed_at = $completedAt
    repository = "X84657465/global-citizen-ai-network"
    branch = $branch
    summary = [ordered]@{ passed = $passed; blocked_or_pending = $blocked; failed = $failed }
    checks = @($Checks)
  }
  $json = $report | ConvertTo-Json -Depth 14
  [System.IO.File]::WriteAllText($reportPath, $json, [System.Text.UTF8Encoding]::new($false))
  [System.IO.File]::WriteAllText($latestPath, $json, [System.Text.UTF8Encoding]::new($false))
  Write-Host ""
  Write-Host ("OVERALL: " + $overall + " | PASS " + $passed + " | BLOCKED/PENDING/NOT RUN " + $blocked + " | FAIL " + $failed)
  Write-Host ("Report: " + $reportPath)
  Write-Host ""
  if (Test-Path -LiteralPath $tempRoot) {
    Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
}

if ($failed -gt 0) { exit 1 }
if ($CI) { exit 0 }
if ($blocked -gt 0) { exit 2 }
exit 0
