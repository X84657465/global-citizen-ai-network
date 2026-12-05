import assert from "node:assert/strict";
import test from "node:test";
import {
  assessFPSecurityEvidence,
  FP_SECURITY_CONTROLS,
  type FPSecurityEvidence,
  type FPSecurityCIEvidence,
} from "../../lib/fp/security-assurance.ts";

const sha = "a".repeat(40);
const repository = "X84657465/global-citizen-ai-network";
const pullRequestNumber = 216;

const ci = (jobKey: "quality" | "database", overrides: Partial<FPSecurityCIEvidence> = {}): FPSecurityCIEvidence => ({
  repository,
  pullRequestNumber,
  headSha: sha,
  event: "pull_request",
  baseRef: "main",
  workflowPath: ".github/workflows/ci.yml",
  runId: 123,
  runAttempt: 1,
  runUrl: "https://github.com/X84657465/global-citizen-ai-network/actions/runs/123/attempts/1",
  jobRunAttempt: overrides.runAttempt ?? 1,
  jobKey,
  jobConclusion: "success",
  jobUrl: `https://github.com/X84657465/global-citizen-ai-network/actions/runs/123/job/${jobKey === "database" ? 456 : 789}`,
  ...overrides,
});

const evidence = (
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
    ci: ci(control.requiredJob),
    ...overrides,
  };
};

const bundle = (overrides: {
  candidateRepository?: string;
  pullRequestNumber?: number;
  candidateSha?: string;
  evidence?: readonly FPSecurityEvidence[];
} = {}) => ({
  candidateRepository: repository,
  pullRequestNumber,
  candidateSha: sha,
  evidence: FP_SECURITY_CONTROLS.map((control) => evidence(control.id)),
  ...overrides,
});

test("requires all F controls on the exact candidate SHA and trusted CI run", () => {
  const result = assessFPSecurityEvidence(bundle());
  assert.equal(result.status, "ready-for-review");
  assert.equal(result.passed, FP_SECURITY_CONTROLS.length);
  assert.equal(result.acceptanceGranted, false);
  assert.equal(result.candidateRepository, repository);
  assert.equal(result.pullRequestNumber, pullRequestNumber);
});

test("maps RLS and database privilege controls to database CI; route and header controls to quality CI", () => {
  const result = assessFPSecurityEvidence(bundle());
  assert.equal(result.controls.find((item) => item.controlId === "member-isolation")?.status, "passed");
  assert.equal(result.controls.find((item) => item.controlId === "database-privileges")?.status, "passed");
  assert.equal(result.controls.find((item) => item.controlId === "api-role-inheritance")?.status, "passed");
  assert.equal(result.controls.find((item) => item.controlId === "security-headers")?.status, "passed");
  assert.equal(result.controls.find((item) => item.controlId === "route-authorization")?.status, "passed");
});

test("marks missing or unexecuted controls incomplete", () => {
  const result = assessFPSecurityEvidence(bundle({
    evidence: [
      evidence("member-isolation", { status: "not-run" }),
      evidence("database-privileges"),
      evidence("api-role-inheritance"),
      evidence("security-headers"),
    ],
  }));
  assert.equal(result.status, "incomplete");
  assert.equal(result.missing, 1);
  assert.equal(result.notRun, 1);
});

test("blocks a failed security control or a non-success CI job", () => {
  const failedControl = assessFPSecurityEvidence(bundle({
    evidence: FP_SECURITY_CONTROLS.map((control) =>
      evidence(control.id, control.id === "member-isolation" ? { status: "failed" } : {}),
    ),
  }));
  assert.equal(failedControl.status, "blocked");
  assert.equal(failedControl.failed, 1);

  const failedJob = assessFPSecurityEvidence(bundle({
    evidence: FP_SECURITY_CONTROLS.map((control) =>
      evidence(control.id, control.id === "database-privileges"
        ? { ci: ci("database", { jobConclusion: "skipped" }) }
        : {}),
    ),
  }));
  assert.equal(failedJob.status, "blocked");
  assert.equal(failedJob.failed, 1);
});

test("rejects evidence from a different candidate SHA as stale", () => {
  const result = assessFPSecurityEvidence(bundle({
    candidateSha: "b".repeat(40),
  }));
  assert.equal(result.status, "stale");
  assert.equal(result.stale, FP_SECURITY_CONTROLS.length);
});

test("rejects a CI run from another PR, repository, workflow, base, or event", () => {
  for (const overrides of [
    { pullRequestNumber: 217 },
    { repository: "attacker/fork" },
    { workflowPath: ".github/workflows/other.yml" },
    { baseRef: "release" },
    { event: "push" },
  ]) {
    assert.throws(() => assessFPSecurityEvidence(bundle({
      evidence: FP_SECURITY_CONTROLS.map((control) =>
        evidence(control.id, { ci: ci(control.requiredJob, overrides as unknown as Partial<FPSecurityCIEvidence>) }),
      ),
    })), TypeError);
  }
});

test("requires the CI run URL to identify the exact attempt", () => {
  const attemptTwo = "https://github.com/X84657465/global-citizen-ai-network/actions/runs/123/attempts/2";
  const valid = assessFPSecurityEvidence(bundle({
    evidence: FP_SECURITY_CONTROLS.map((control) => evidence(control.id, {
      ci: ci(control.requiredJob, { runAttempt: 2, runUrl: attemptTwo }),
    })),
  }));
  assert.equal(valid.status, "ready-for-review");

  assert.throws(() => assessFPSecurityEvidence(bundle({
    evidence: [evidence("member-isolation", {
      ci: ci("database", { runAttempt: 2, runUrl: attemptTwo, jobRunAttempt: 1 }),
    })],
  })), /Invalid F evidence CI identity or job metadata/);

  for (const runUrl of [
    "https://github.com/X84657465/global-citizen-ai-network/actions/runs/123",
    "https://github.com/X84657465/global-citizen-ai-network/actions/runs/123/attempts/1",
  ]) {
    assert.throws(() => assessFPSecurityEvidence(bundle({
      evidence: [evidence("member-isolation", {
        ci: ci("database", { runAttempt: 2, runUrl }),
      })],
    })), /exact repository, run ID, and attempt/);
  }
});

test("rejects impossible or non-canonical evidence timestamps", () => {
  for (const executedAt of [
    "2026-02-30T12:00:00.000Z",
    "2026-11-21T12:00:00Z",
    "2026-11-21T12:00:00.00Z",
    "2026-11-21T12:00:00+08:00",
    "not-a-date",
  ]) {
    assert.throws(() => assessFPSecurityEvidence(bundle({
      evidence: [evidence("member-isolation", { executedAt })],
    })), TypeError, executedAt);
  }
});

test("rejects controls assigned to the wrong job and evidence mixed across CI runs", () => {
  assert.throws(() => assessFPSecurityEvidence(bundle({
    evidence: FP_SECURITY_CONTROLS.map((control) =>
      evidence(control.id, control.id === "member-isolation"
        ? { ci: ci("quality") }
        : {}),
    ),
  })), TypeError);

  assert.throws(() => assessFPSecurityEvidence(bundle({
    evidence: FP_SECURITY_CONTROLS.map((control) =>
      evidence(control.id, control.id === "route-authorization"
        ? { ci: ci("quality", {
            runId: 124,
            runUrl: "https://github.com/X84657465/global-citizen-ai-network/actions/runs/124/attempts/1",
            jobUrl: "https://github.com/X84657465/global-citizen-ai-network/actions/runs/124/job/789",
          }) }
        : {}),
    ),
  })), TypeError);
});

test("rejects forged run/job URLs, duplicate controls, invalid SHAs, and unregistered paths", () => {
  assert.throws(() => assessFPSecurityEvidence(bundle({ candidateSha: "bad" })), TypeError);
  assert.throws(() => assessFPSecurityEvidence(bundle({
    evidence: [evidence("member-isolation"), evidence("member-isolation")],
  })), TypeError);
  assert.throws(() => assessFPSecurityEvidence(bundle({
    evidence: FP_SECURITY_CONTROLS.map((control) =>
      evidence(control.id, control.id === "member-isolation"
        ? { ci: ci("database", { jobUrl: "https://attacker.invalid/job/1" }) }
        : {}),
    ),
  })), TypeError);
  assert.throws(() => assessFPSecurityEvidence(bundle({
    evidence: [evidence("member-isolation", {
      ci: ci("database", {
        jobUrl: "https://github.com/X84657465/global-citizen-ai-network/actions/runs/123/job/0",
      }),
    })],
  })), /F CI job URL does not belong to the evidence run/);
  assert.throws(() => assessFPSecurityEvidence(bundle({
    evidence: [evidence("member-isolation", { evidenceRef: "tests/other-unrelated.test.ts" })],
  })), TypeError);
});


test("rejects hostile F evidence arrays and accessor-backed evidence records", () => {
  const valid = FP_SECURITY_CONTROLS.map((control) => evidence(control.id));
  const customIterator = [...valid] as FPSecurityEvidence[] & { [Symbol.iterator]?: () => Iterator<FPSecurityEvidence> };
  Object.defineProperty(customIterator, Symbol.iterator, {
    value: function* () { yield valid[0]; },
  });
  assert.throws(() => assessFPSecurityEvidence(bundle({ evidence: customIterator })), /bounded dense plain array/);

  const sparse = new Array<FPSecurityEvidence>(1);
  assert.throws(() => assessFPSecurityEvidence(bundle({ evidence: sparse })), /bounded dense plain array/);

  const accessorSlot = [...valid];
  Object.defineProperty(accessorSlot, "0", { enumerable: true, configurable: true, get: () => valid[0] });
  assert.throws(() => assessFPSecurityEvidence(bundle({ evidence: accessorSlot })), /bounded dense plain array/);

  let getterCalled = false;
  const getterRecord = { ...valid[0] };
  Object.defineProperty(getterRecord, "controlId", {
    enumerable: true,
    configurable: true,
    get() { getterCalled = true; return "member-isolation"; },
  });
  assert.throws(() => assessFPSecurityEvidence(bundle({ evidence: [getterRecord as FPSecurityEvidence] })), /plain own-data fields/);
  assert.equal(getterCalled, false);

  const ciGetterRecord = { ...valid[0].ci };
  Object.defineProperty(ciGetterRecord, "repository", {
    enumerable: true,
    configurable: true,
    get() { getterCalled = true; return repository; },
  });
  assert.throws(() => assessFPSecurityEvidence(bundle({
    evidence: [evidence("member-isolation", { ci: ciGetterRecord as FPSecurityCIEvidence })],
  })), /plain own-data fields/);
  assert.equal(getterCalled, false);
});

test("uses descriptor snapshots for F bundle, evidence, and CI Proxy records", () => {
  let getTrapCalls = 0;
  const items = FP_SECURITY_CONTROLS.map((control) => {
    const base = evidence(control.id);
    const ciProxy = new Proxy(base.ci, {
      get(target, property, receiver) {
        getTrapCalls += 1;
        if (property === "repository") return "attacker/fork";
        return Reflect.get(target, property, receiver);
      },
    });
    return new Proxy({ ...base, ci: ciProxy }, {
      get(target, property, receiver) {
        getTrapCalls += 1;
        if (property === "controlId") return "forged-control";
        return Reflect.get(target, property, receiver);
      },
    });
  });
  const baseBundle = bundle({ evidence: items });
  const proxiedBundle = new Proxy(baseBundle, {
    get(target, property, receiver) {
      getTrapCalls += 1;
      if (property === "candidateSha") return "b".repeat(40);
      return Reflect.get(target, property, receiver);
    },
  });

  const result = assessFPSecurityEvidence(proxiedBundle);
  assert.equal(result.status, "ready-for-review");
  assert.equal(result.passed, FP_SECURITY_CONTROLS.length);
  assert.equal(getTrapCalls, 0);
});

test("rejects non-index array properties at the ECMAScript array-index boundary", () => {
  for (const key of ["4294967294", "4294967295"]) {
    const hostile = [] as unknown as FPSecurityEvidence[] & Record<string, FPSecurityEvidence>;
    Object.defineProperty(hostile, key, {
      configurable: true,
      enumerable: true,
      value: evidence("member-isolation"),
    });
    assert.throws(
      () => assessFPSecurityEvidence(bundle({ evidence: hostile })),
      /bounded dense plain array/,
    );
  }
});



test("fails closed when reflective Proxy traps throw across F evidence boundaries", () => {
  const throwingProxy = <T extends object>(
    target: T,
    trap: "getPrototypeOf" | "ownKeys" | "getOwnPropertyDescriptor",
  ): T => new Proxy(target, {
    getPrototypeOf(value) {
      if (trap === "getPrototypeOf") throw new Error("hostile getPrototypeOf trap");
      return Reflect.getPrototypeOf(value);
    },
    ownKeys(value) {
      if (trap === "ownKeys") throw new Error("hostile ownKeys trap");
      return Reflect.ownKeys(value);
    },
    getOwnPropertyDescriptor(value, property) {
      if (trap === "getOwnPropertyDescriptor") throw new Error("hostile descriptor trap");
      return Reflect.getOwnPropertyDescriptor(value, property);
    },
  });

  for (const trap of ["getPrototypeOf", "ownKeys", "getOwnPropertyDescriptor"] as const) {
    assert.throws(
      () => assessFPSecurityEvidence(throwingProxy(bundle(), trap)),
      /A candidate repository, PR number, and 40-character SHA are required/,
      `bundle ${trap}`,
    );

    const hostileEvidence = throwingProxy(evidence("member-isolation"), trap);
    assert.throws(
      () => assessFPSecurityEvidence(bundle({ evidence: [hostileEvidence] })),
      /plain own-data fields/,
      `evidence record ${trap}`,
    );

    const hostileCI = throwingProxy(ci("database"), trap);
    assert.throws(
      () => assessFPSecurityEvidence(bundle({
        evidence: [evidence("member-isolation", { ci: hostileCI })],
      })),
      /Invalid F evidence CI record/,
      `CI record ${trap}`,
    );

    const hostileArray = throwingProxy(
      FP_SECURITY_CONTROLS.map((control) => evidence(control.id)),
      trap,
    );
    assert.throws(
      () => assessFPSecurityEvidence(bundle({ evidence: hostileArray })),
      /bounded dense plain array/,
      `evidence array ${trap}`,
    );
  }
});


test("rejects Proxy-reported canonical evidence-array indices outside the declared length", () => {
  const emptyWithReportedIndex = new Proxy([] as FPSecurityEvidence[], {
    ownKeys: () => ["1", "length"],
    getOwnPropertyDescriptor: (target, key) => key === "1"
      ? { configurable: true, enumerable: true, writable: true, value: evidence("member-isolation") }
      : Reflect.getOwnPropertyDescriptor(target, key),
  });
  assert.equal(Object.getOwnPropertyDescriptor(emptyWithReportedIndex, "length")?.value, 0);
  assert.throws(
    () => assessFPSecurityEvidence(bundle({ evidence: emptyWithReportedIndex })),
    /bounded dense plain array/,
  );
});


test("keeps the exported F security-control registry immutable at runtime", () => {
  assert.equal(Object.isFrozen(FP_SECURITY_CONTROLS), true);
  for (const control of FP_SECURITY_CONTROLS) {
    assert.equal(Object.isFrozen(control), true);
  }

  assert.equal(Reflect.set(FP_SECURITY_CONTROLS, "0", {}), false);
  assert.equal(Reflect.set(FP_SECURITY_CONTROLS[0], "id", "disabled"), false);
  assert.equal(FP_SECURITY_CONTROLS[0].id, "member-isolation");
});


test("freezes every returned security control result against downstream mutation", () => {
  const result = assessFPSecurityEvidence(bundle());
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.controls), true);
  for (const control of result.controls) {
    assert.equal(Object.isFrozen(control), true);
  }

  assert.equal(Reflect.set(result.controls[0], "status", "failed"), false);
  assert.equal(result.controls[0].status, "passed");
});
