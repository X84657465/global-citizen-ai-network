/**
 * F–G integration gate.
 *
 * Binds validated security-control evidence (F) to the exact CI run
 * evaluated by release assurance (G). This is advisory only and never grants
 * acceptance, approval, merge, or deployment authority.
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

function snapshotIntegrationEnvelope(value: unknown): FPGIntegrationEvidenceBundle {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("F–G integration evidence must be a plain own-data envelope.");
  }
  try {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError("F–G integration evidence must be a plain own-data envelope.");
    }
    const keys = Reflect.ownKeys(value);
    if (keys.length !== 2 || keys.some((key) => key !== "security" && key !== "release")) {
      throw new TypeError("F–G integration evidence must contain only security and release.");
    }
    const snapshot = Object.create(null) as Record<string, unknown>;
    for (const key of ["security", "release"] as const) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !descriptor.enumerable || !("value" in descriptor) || descriptor.value == null) {
        throw new TypeError("F–G integration evidence must use own data fields.");
      }
      snapshot[key] = descriptor.value;
    }
    return snapshot as unknown as FPGIntegrationEvidenceBundle;
  } catch (error) {
    if (error instanceof TypeError) throw error;
    throw new TypeError("F–G integration evidence envelope could not be safely inspected.");
  }
}

export function assessFPGIntegrationEvidence(
  input: FPGIntegrationEvidenceBundle,
): FPGIntegrationAssessment {
  const bundle = snapshotIntegrationEnvelope(input);
  const security = assessFPSecurityEvidence(bundle.security);
  const release = assessGExactHeadEvidence(bundle.release);

  const candidateMatches =
    security.candidateRepository === release.candidateRepository &&
    security.candidateSha.toLowerCase() === release.candidateSha.toLowerCase() &&
    security.pullRequestNumber === release.pullRequestNumber;

  // ciRun is emitted only by F after its evidence records have been validated.
  // Never reread the caller-controlled evidence array after that validation.
  const sharedRun = security.ciRun;
  const runMatches = Boolean(
    sharedRun &&
    sharedRun.runId === release.runId &&
    sharedRun.runAttempt === release.runAttempt,
  );

  const status = security.status === "blocked" || release.status === "blocked"
    ? "blocked"
    : security.status === "stale" || release.status === "stale" || !candidateMatches || (sharedRun !== null && !runMatches)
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
