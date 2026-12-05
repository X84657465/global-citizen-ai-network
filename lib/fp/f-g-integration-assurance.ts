/**
 * F–G integration gate.
 *
 * Binds the security-control evidence (F) to the exact shared CI run
 * evaluated by release assurance (G). This is an advisory evidence check:
 * it never grants acceptance, approval, merge, or deployment authority.
 */
import {
  assessFPSecurityEvidence,
  type FPSecurityEvidenceBundle,
  type FPSecurityAssessment,
} from "./security-assurance.ts";
import {
  assessGExactHeadEvidence,
  type GAcceptanceBundle,
  type GAcceptanceAssessment,
} from "./release-assurance.ts";

export interface FPGIntegrationEvidenceBundle {
  readonly security: FPSecurityEvidenceBundle;
  readonly release: GAcceptanceBundle;
}

export interface FPGIntegrationAssessment {
  readonly schemaVersion: "1";
  readonly candidateRepository: string;
  readonly candidateSha: string;
  readonly pullRequestNumber: number;
  readonly status: "blocked" | "stale" | "incomplete" | "ready-for-review";
  readonly reason: string;
  readonly security: FPSecurityAssessment;
  readonly release: GAcceptanceAssessment;
  readonly sharedRun: {
    readonly runId: number;
    readonly runAttempt: number;
  } | null;
  readonly acceptanceGranted: false;
  readonly mergeAuthorized: false;
  readonly deploymentAuthorized: false;
}

function snapshotIntegrationRoot(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  try {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return null;
    const keys = Reflect.ownKeys(value);
    if (keys.some((key) => typeof key !== "string" || !["security", "release"].includes(key))) return null;
    if (!keys.includes("security") || !keys.includes("release")) return null;

    const snapshot = Object.create(null) as Record<string, unknown>;
    for (const key of keys as string[]) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) return null;
      snapshot[key] = descriptor.value;
    }
    return snapshot;
  } catch {
    return null;
  }
}

export function assessFPGIntegrationEvidence(
  bundle: FPGIntegrationEvidenceBundle,
): FPGIntegrationAssessment {
  const input = snapshotIntegrationRoot(bundle);
  if (!input) {
    throw new TypeError("F–G security and release evidence bundles must be plain own-data records.");
  }

  const security = assessFPSecurityEvidence(input.security as FPSecurityEvidenceBundle);
  const release = assessGExactHeadEvidence(input.release as GAcceptanceBundle);

  const candidateMatches =
    security.candidateRepository === release.candidateRepository &&
    security.candidateSha.toLowerCase() === release.candidateSha.toLowerCase() &&
    security.pullRequestNumber === release.pullRequestNumber;

  const sharedRun = security.ciRun;
  const runMatches = Boolean(
    sharedRun &&
    sharedRun.runId === release.runId &&
    sharedRun.runAttempt === release.runAttempt,
  );

  const status = security.status === "blocked" || release.status === "blocked"
    ? "blocked"
    : !candidateMatches || (sharedRun !== null && !runMatches)
      ? "stale"
      : security.status !== "ready-for-review" || release.status !== "ready-for-review" || !runMatches
        ? "incomplete"
        : "ready-for-review";

  const reason = status === "blocked"
    ? "F security or G release evidence contains a failed required control/job."
    : status === "stale"
      ? "F and G evidence do not identify the same repository, PR, candidate SHA, workflow run, and attempt."
      : status === "incomplete"
        ? "F and G evidence is incomplete or cannot yet be bound to one exact CI run and attempt."
        : "F security controls and G required jobs pass on the same exact candidate run; independent review is still required.";

  return Object.freeze({
    schemaVersion: "1",
    candidateRepository: release.candidateRepository,
    candidateSha: release.candidateSha,
    pullRequestNumber: release.pullRequestNumber,
    status,
    reason,
    security,
    release,
    sharedRun,
    acceptanceGranted: false,
    mergeAuthorized: false,
    deploymentAuthorized: false,
  });
}
