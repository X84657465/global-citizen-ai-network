import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { isDeepStrictEqual, TextDecoder } from "node:util";
import { validateLocalFactoryTask } from "./agent-factory-local-adapter.mjs";
import { LOCAL_FACTORY_SPOOL_KEY } from "./agent-factory-local-spool-contract.mjs";

const MAX_MANIFEST_BYTES = 32 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true });

function readManifest(path) {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_MANIFEST_BYTES) {
      throw new Error("Spool manifests must be regular files of at most 32 KiB.");
    }
    const buffer = Buffer.alloc(MAX_MANIFEST_BYTES + 1);
    let size = 0;
    while (size < buffer.length) {
      const count = readSync(fd, buffer, size, buffer.length - size, null);
      if (count === 0) break;
      size += count;
    }
    if (size > MAX_MANIFEST_BYTES) throw new Error("Spool manifest exceeds 32 KiB.");
    return buffer.subarray(0, size);
  } finally {
    closeSync(fd);
  }
}

function parseManifest(bytes) {
  let manifest;
  try {
    manifest = JSON.parse(decoder.decode(bytes));
  } catch {
    throw new Error("Spool manifest must contain valid UTF-8 JSON.");
  }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) ||
      Object.keys(manifest).sort().join(",") !== "oracle_files,schema_version,task" ||
      manifest.schema_version !== 1 || !Array.isArray(manifest.oracle_files)) {
    throw new Error("Spool manifest requires schema_version 1, task and oracle_files.");
  }
  return { task: validateLocalFactoryTask(manifest.task), oracleTestFiles: manifest.oracle_files };
}

export function createLocalFactorySpool({ directory, queue, prepareTask, report, reportError }) {
  if (!isAbsolute(directory)) throw new Error("GCAN_FACTORY_SPOOL_DIR must be an absolute operator-owned directory.");
  const accepted = new Map();
  const lastErrors = new Map();
  let nextScanAt = 0;

  function warn(key, error) {
    const message = error instanceof Error ? error.message : "Unknown spool error.";
    if (lastErrors.get(key) === message) return;
    lastErrors.set(key, message);
    reportError({
      event: key ? "spool_task_rejected" : "spool_unavailable",
      ...(key ? { key } : {}),
      error: message,
    });
  }

  return function scanSpool() {
    const now = performance.now();
    if (now < nextScanAt) return;
    nextScanAt = now + 1_000;

    let entries;
    try {
      if (!lstatSync(directory).isDirectory()) {
        throw new Error("GCAN_FACTORY_SPOOL_DIR must be a directory, with no symbolic link at that path.");
      }
      entries = readdirSync(directory, { withFileTypes: true });
      lastErrors.delete(null);
    } catch (error) {
      warn(null, error);
      return;
    }

    const keys = new Set();
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const key = entry.name.slice(0, -5);
      if (!LOCAL_FACTORY_SPOOL_KEY.test(key)) continue;
      keys.add(key);
      try {
        const bytes = readManifest(join(directory, entry.name));
        const digest = createHash("sha256").update(bytes).digest("hex");
        if (accepted.get(key) !== digest) {
          const id = "local-spool-" + key;
          const sourceEnvelope = { schema_version: 1, kind: "local-spool-source", key, manifest_sha256: digest };
          const existing = queue.get(id);
          if (existing) {
            if (!isDeepStrictEqual(existing.payload.source_envelope, sourceEnvelope)) {
              throw new Error("Spool key is already bound to a different manifest; use a new key for a new task.");
            }
          } else {
            const { task, oracleTestFiles } = parseManifest(bytes);
            const payload = prepareTask({ taskId: id, task, oracleTestFiles, sourceEnvelope });
            const queued = queue.addFromSpool({ id, title: task.title, payload, sourceEnvelope });
            if (queued.created) report({ event: "spool_task_queued", key, task_id: id });
          }
          accepted.set(key, digest);
        }
        lastErrors.delete(key);
      } catch (error) {
        if (error?.code !== "ENOENT") warn(key, error);
      }
    }
    for (const key of accepted.keys()) if (!keys.has(key)) accepted.delete(key);
    for (const key of lastErrors.keys()) if (!keys.has(key)) lastErrors.delete(key);
  };
}
