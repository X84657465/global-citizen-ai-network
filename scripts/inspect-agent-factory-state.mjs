import { createFactoryStateStore } from "../lib/agent-factory-state-store.mjs";
import { projectFactoryTaskRecords } from "../lib/agent-factory-state-projection.mjs";
import { createGitHubApiClient } from "../lib/github-api-client.mjs";

const repository = process.env.GITHUB_REPOSITORY ?? "";
const token = process.env.GITHUB_TOKEN ?? "";
const apiBase = (process.env.GITHUB_API_URL || "https://api.github.com").replace(/\\/+$/, "");

async function main() {
  if (!/^[A-Za-z0-9_.-]+\\/[A-Za-z0-9_.-]+$/.test(repository) || !token) {
    throw new Error("GITHUB_REPOSITORY and GITHUB_TOKEN are required.");
  }
  const api = createGitHubApiClient({
    baseUrl: apiBase,
    token,
    timeoutMs: 15_000,
    maxRetries: 2,
    maxInlineRetryDelayMs: 30_000,
  });
  const store = createFactoryStateStore(api, {
    repository,
    issueNumber: process.env.AGENT_FACTORY_STATE_ISSUE_NUMBER,
    allowCompressedWrites: false,
  });
  // Intentionally call only read(): never controller.run(), check(), plan(),
  // migrate(), write(), or any recovery transition from this inspection path.
  const snapshot = await store.read();
  const projection = projectFactoryTaskRecords(snapshot.state);
  process.stdout.write(JSON.stringify({
    source_issue_number: snapshot.issue?.number ?? null,
    migrated: snapshot.migrated,
    compressed: snapshot.compressed === true,
    projection,
  }, null, 2) + "\\n");
}

main().catch((error) => {
  console.error("Read-only Factory state inspection failed: " + String(error?.message ?? error));
  process.exitCode = 1;
});
