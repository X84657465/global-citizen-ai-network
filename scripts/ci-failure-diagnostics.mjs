import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createCiFailureReport } from "../lib/ci-failure-diagnostics.mjs";

const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const readJson = path => {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return undefined; }
};

const env = process.env;
const captured = readJson(env.CI_CAPTURE_STATUS_JSON);
const capture = isObject(captured) ? captured : {};
const unavailable = (source, errorClass) => {
  if (capture[source]?.status !== "UNAVAILABLE") {
    capture[source] = { status: "UNAVAILABLE", error_class: errorClass, http_status: null };
  }
};
function readArray(path, key, source, validEntry) {
  const value = readJson(path);
  const entries = isObject(value) ? value[key] : null;
  if (!Array.isArray(entries) || !entries.every(validEntry)) {
    unavailable(source, value === undefined ? "UnreadablePayload" : "MalformedPayload");
    return [];
  }
  return entries;
}

const metadata = readJson(env.CI_RUN_JSON);
const trusted = {
  id: Number(env.GITHUB_RUN_ID),
  run_attempt: Number(env.GITHUB_RUN_ATTEMPT),
  head_sha: env.CI_EXPECTED_HEAD_SHA,
  status: "unknown",
  conclusion: null,
  workflow_id: 0,
  head_branch: env.GITHUB_REF_NAME,
};
const metadataHasSha = typeof metadata?.head_sha === "string" && /^[a-f0-9]{40}$/i.test(metadata.head_sha);
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;
const metadataValid = isObject(metadata) && positiveInteger(metadata.id) &&
  positiveInteger(metadata.run_attempt) && metadataHasSha &&
  typeof metadata.status === "string" && metadata.status !== "";
if (!metadataValid) unavailable("run_metadata", metadata === undefined ? "UnreadablePayload" : "MalformedPayload");
// An explicit conflicting SHA is not "unavailable," even when other fields are malformed.
if (metadataHasSha &&
    metadata.head_sha.toLowerCase() !== trusted.head_sha?.toLowerCase()) {
  throw new Error("Stale CI evidence rejected: run SHA differs from expected head SHA.");
}
if ((env.GITHUB_RUN_ID && positiveInteger(metadata?.id) && metadata.id !== trusted.id) ||
    (env.GITHUB_RUN_ATTEMPT && positiveInteger(metadata?.run_attempt) && metadata.run_attempt !== trusted.run_attempt)) {
  throw new Error("Stale CI evidence rejected: run ID or attempt differs from the workflow context.");
}
const metadataVerified = metadataValid && capture.run_metadata?.status !== "UNAVAILABLE";
const run = metadataVerified ? metadata : trusted;
const jobs = readArray(env.CI_JOBS_JSON, "jobs", "jobs", job =>
  isObject(job) && typeof job.name === "string" &&
  (job.steps == null || (Array.isArray(job.steps) && job.steps.every(isObject))) &&
  (job.labels == null || (Array.isArray(job.labels) && job.labels.every(label => typeof label === "string"))));
const siblingRuns = readArray(env.CI_SIBLING_RUNS_JSON, "workflow_runs", "sibling_runs", isObject);
let logText = "";
try { logText = readFileSync(env.CI_FAILED_LOG, "utf8"); } catch { /* No log evidence is not success. */ }
if (!logText.trim()) unavailable("logs", "MissingLog");

const report = createCiFailureReport({
  run, jobs, siblingRuns, logText, expectedHeadSha: trusted.head_sha, capture,
});
report.exact_sha_match = metadataVerified;
if (!metadataVerified || capture.jobs?.status === "UNAVAILABLE") report.complete_ci_pass = false;
const output = env.CI_DIAGNOSTICS_OUTPUT ?? "artifacts/ci-failure-diagnostics.json";
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, JSON.stringify(report, null, 2) + "\n", "utf8");
if (env.GITHUB_STEP_SUMMARY) {
  const lines = [
    "## Exact-SHA CI diagnostics", "Run: #" + report.run_id, "Head SHA: " + report.head_sha,
    "Exact SHA match: " + (metadataVerified ? "yes" : "unverified; expected SHA from workflow context"),
    "Complete CI pass: " + report.complete_ci_pass,
    "Blocker: " + (report.blocker ?? "none"),
    "Failure category: " + (report.failure_category ?? "none"), "Failed steps:",
    ...report.failed_steps.map(step => "- " + step.job + " / " + step.name + " (" + step.conclusion + ")"),
    "Required jobs:", ...report.required_jobs.map(job => "- " + job.name + ": " + job.conclusion),
  ];
  writeFileSync(env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n", { flag: "a" });
}
