export const CANDIDATE_ADMISSION_POLICY_PATHS = Object.freeze([
  ".github/workflows/ci.yml",
  ".github/workflows/factory-candidate-admission.yml",
  "tests/factory-candidate-admission-policy.test.mjs",
  "scripts/factory-candidate-policy-applicability.mjs",
  "scripts/pr-acceptance-policy.cjs",
  ".github/workflows/pr-acceptance.yml",
  "tests/pr-acceptance-policy.test.mjs",
]);

export function resolveCandidateAdmissionPolicyApplicability({ changedFiles, candidateTestExists } = {}) {
  if (!Array.isArray(changedFiles) || typeof candidateTestExists !== "boolean" ||
      changedFiles.some((path) => typeof path !== "string" || path.length === 0)) {
    throw new TypeError("Changed PR paths and candidate test presence are required.");
  }
  const policyPaths = new Set(CANDIDATE_ADMISSION_POLICY_PATHS);
  const touchesPolicy = changedFiles.some((path) => policyPaths.has(path));
  if (touchesPolicy && !candidateTestExists) {
    throw new Error("Applicable candidate changes Factory admission policy but omits its required regression test.");
  }
  return {
    applicable: touchesPolicy || candidateTestExists,
    touches_policy: touchesPolicy,
    candidate_test_present: candidateTestExists,
  };
}
