import assert from "node:assert/strict";
import test from "node:test";
import {
  assessFPGIntegrationEvidence,
  type FPGIntegrationEvidenceBundle,
} from "../../lib/fp/f-g-integration-assurance.ts";
import {
  FP_SECURITY_CONTROLS,
  type FPSecurityEvidence,
  type FPSecurityCIEvidence,
} from "../../lib/fp/security-assurance.ts";
import { G_REQUIRED_CI_JOBS } from "../../lib/fp/release-assurance.ts";

const repository = "X84657465/global-citizen-ai-network";
const sha = "a".repeat(40);
const runId = 123;
const runAttempt = 1;
const runBaseUrl = `https://github.com/${repository}/actions/runs/${runId}`;
const runUrl = `${runBaseUrl}/attempts/${runAttempt}`;

const securityCI = (
  jobKey: "quality" | "database",
  overrides: Partial<FPSecurityCIEvidence> = {},
): FPSecurityCIEvidence => ({
  repository,
  pullRequestNumber: 226,
  headSha: sha,
  event: "pull_request",
  baseRef: "main",
  workflowPath: ".github/workflows/ci.yml",
  runId,
  runAttempt,
  jobRunAttempt: runAttempt,
  runUrl,
  jobKey,
  jobConclusion: "success",
  jobUrl: `${runBaseUrl}/job/${jobKey === "database" ? 456 : 789}`,
  ...overrides,
});

const makeSecurityEvidence = (
  controlId: FPSecurityEvidence["controlId"],
  overrides: Partial<FPSecurityEvidence> = {},
): FPSecurityEvidence => {
  const control = FP_SECURITY_CONTROLS.find((item) => item.id === controlId)!;
  return {
    controlId,
    testedSha: sha,
    status: "passed",
    evidenceRef: control.evidencePath,
    executedAt: "2026-11-21T12:00:00.000Z",
    ci: securityCI(control.requiredJob),
    ...overrides,
  };
};

const bundle = (overrides: {
  securityEvidence?: readonly FPSecurityEvidence[];
  releaseRunId?: number;
  releaseAttempt?: number;
  candidateSha?: string;
  evidenceSha?: string;
  evidenceHeadSha?: string;
  releaseHeadSha?: string;
  releaseConclusion?: "success" | "failure" | "cancelled" | "skipped" | "timed_out" | "action_required" | "neutral" | null;
  failedJob?: string;
} = {}): FPGIntegrationEvidenceBundle => {
  const releaseRunId = overrides.releaseRunId ?? runId;
  const releaseAttempt = overrides.releaseAttempt ?? runAttempt;
  const candidateSha = overrides.candidateSha ?? sha;
  const releaseRunBaseUrl = `https://github.com/${repository}/actions/runs/${releaseRunId}`;
  const releaseRunUrl = `${releaseRunBaseUrl}/attempts/${releaseAttempt}`;
  return {
    security: {
      candidateRepository: repository,
      pullRequestNumber: 226,
      candidateSha,
      evidence: overrides.securityEvidence ?? FP_SECURITY_CONTROLS.map((control) => makeSecurityEvidence(control.id, {
        testedSha: overrides.evidenceSha ?? sha,
        ci: securityCI(control.requiredJob, { headSha: overrides.evidenceHeadSha ?? sha }),
      })),
    },
    release: {
      candidateRepository: repository,
      candidateSha,
      pullRequestNumber: 226,
      run: {
        runId: releaseRunId,
        runAttempt: releaseAttempt,
        pullRequestNumber: 226,
        repository,
        headRepository: repository,
        event: "pull_request",
        baseRef: "main",
        headSha: overrides.releaseHeadSha ?? candidateSha,
        workflowPath: ".github/workflows/ci.yml",
        status: "completed",
        conclusion: overrides.releaseConclusion ?? "success",
        runUrl: releaseRunUrl,
        jobs: G_REQUIRED_CI_JOBS.map((jobId, index) => ({
          jobId,
          runAttempt: releaseAttempt,
          status: "completed" as const,
          conclusion: jobId === overrides.failedJob ? "failure" as const : "success" as const,
          jobUrl: `${releaseRunBaseUrl}/job/${456 + index}`,
        })),
      },
    },
  };
};

test("requires F controls and G jobs to share the same exact run and attempt", () => {
  const result = assessFPGIntegrationEvidence(bundle());
  assert.equal(result.status, "ready-for-review");
  assert.equal(result.sharedRun?.runId, runId);
  assert.equal(result.sharedRun?.runAttempt, runAttempt);
  assert.equal(result.acceptanceGranted, false);
  assert.equal(result.mergeAuthorized, false);
  assert.equal(result.deploymentAuthorized, false);
});

test("marks evidence stale when F and G use different run IDs", () => {
  const result = assessFPGIntegrationEvidence(bundle({ releaseRunId: 124 }));
  assert.equal(result.status, "stale");
  assert.match(result.reason, /same repository, PR, candidate SHA, workflow run, and attempt/);
});

test("marks evidence stale when F and G use different run attempts", () => {
  const result = assessFPGIntegrationEvidence(bundle({ releaseAttempt: 2 }));
  assert.equal(result.status, "stale");
});

test("preserves stale when F and G share the same old head, run, and attempt", () => {
  const result = assessFPGIntegrationEvidence(bundle({
    candidateSha: "b".repeat(40),
    evidenceSha: sha,
    evidenceHeadSha: sha,
    releaseHeadSha: sha,
  }));
  assert.equal(result.security.status, "stale");
  assert.equal(result.release.status, "stale");
  assert.equal(result.status, "stale");
});

test("does not infer a shared run when F evidence is absent", () => {
  const result = assessFPGIntegrationEvidence(bundle({ securityEvidence: [] }));
  assert.equal(result.status, "incomplete");
  assert.equal(result.sharedRun, null);
});

test("rejects accessor-backed root envelopes without invoking getters", () => {
  let getterCalls = 0;
  const input = Object.defineProperties({}, {
    security: { enumerable: true, get() { getterCalls += 1; throw new Error("unexpected getter"); } },
    release: { enumerable: true, value: bundle().release },
  });
  assert.throws(() => assessFPGIntegrationEvidence(input as FPGIntegrationEvidenceBundle), /own data fields/);
  assert.equal(getterCalls, 0);
});

test("does not read root Proxy properties through get traps", () => {
  let getCalls = 0;
  const valid = bundle();
  const input = new Proxy(valid, {
    get(target, property, receiver) {
      getCalls += 1;
      return Reflect.get(target, property, receiver);
    },
  });
  const result = assessFPGIntegrationEvidence(input);
  assert.equal(result.status, "ready-for-review");
  assert.equal(getCalls, 0);
});

test("blocks the integrated result when a required G job fails", () => {
  const result = assessFPGIntegrationEvidence(bundle({ failedJob: "database" }));
  assert.equal(result.status, "blocked");
  assert.equal(result.acceptanceGranted, false);
});

test("blocks the integrated result when a registered F control fails", () => {
  const evidence = FP_SECURITY_CONTROLS.map((control) =>
    makeSecurityEvidence(control.id, control.id === "member-isolation" ? { status: "failed" } : {}),
  );
  const result = assessFPGIntegrationEvidence(bundle({ securityEvidence: evidence }));
  assert.equal(result.status, "blocked");
});
