import { gzipSync, gunzipSync } from "node:zlib";
import { createInitialFactoryState, MAX_PROCESSED_EVENTS, MAX_TASK_FAILURES, validateFactoryState } from "./agent-factory-state-machine.mjs";
import { isSafeGitHubRepositoryName } from "./github-repository-name.mjs";

export const FACTORY_STATE_ISSUE_TITLE = "[AI Factory State] Durable scheduler and circuit-breaker state";
const STATE_MARKER = /<!-- agent-factory-state(-gzip)?:([A-Za-z0-9+/=]+) -->/;
const STATE_MARKER_START = /<!-- agent-factory-state(?:-gzip)?:/g;
const MAX_DECOMPRESSED_STATE_BYTES = 256 * 1024;
// Leave headroom below GitHub's 65,536-character Issue body limit.
export const MAX_STATE_ISSUE_BODY_CHARS = 60_000;
export const FACTORY_STATE_CAPACITY_WARNING_RATIO = 0.8;
export const FACTORY_STATE_CAPACITY_CRITICAL_RATIO = 0.95;

function encodeFactoryStateIssueBody(state, compressed = false) {
  validateFactoryState(state);
  const json = Buffer.from(JSON.stringify(state));
  const prefix = "Machine-managed V3 factory state. Do not edit this Issue manually.\n\n";
  const rawBody = prefix + "<!-- agent-factory-state:" + json.toString("base64") + " -->";
  if (!compressed) return rawBody;
  if (json.length > MAX_DECOMPRESSED_STATE_BYTES) {
    throw new Error("Factory state exceeds the bounded decompressed state limit; refusing to write.");
  }
  return prefix + "<!-- agent-factory-state-gzip:" + gzipSync(json).toString("base64") + " -->";
}

export function inspectFactoryStateCapacity(state, { persistedBodyCharacters } = {}) {
  validateFactoryState(state);
  const processedEventCount = state.processed_events.length;
  const rawProjectionCharacters = encodeFactoryStateIssueBody(state).length;
  const observed = Number.isSafeInteger(persistedBodyCharacters) && persistedBodyCharacters > 0;
  const bodyCharacters = observed ? persistedBodyCharacters : rawProjectionCharacters;
  const decompressedBytes = Buffer.byteLength(JSON.stringify(state), "utf8");
  const eventUtilization = processedEventCount / MAX_PROCESSED_EVENTS;
  const bodyUtilization = bodyCharacters / MAX_STATE_ISSUE_BODY_CHARS;
  const decompressedUtilization = decompressedBytes / MAX_DECOMPRESSED_STATE_BYTES;
  const blocked = processedEventCount >= MAX_PROCESSED_EVENTS ||
    bodyCharacters > MAX_STATE_ISSUE_BODY_CHARS || decompressedBytes > MAX_DECOMPRESSED_STATE_BYTES;
  const critical = eventUtilization >= FACTORY_STATE_CAPACITY_CRITICAL_RATIO ||
    bodyUtilization >= FACTORY_STATE_CAPACITY_CRITICAL_RATIO ||
    decompressedUtilization >= FACTORY_STATE_CAPACITY_CRITICAL_RATIO;
  const warning = eventUtilization >= FACTORY_STATE_CAPACITY_WARNING_RATIO ||
    bodyUtilization >= FACTORY_STATE_CAPACITY_WARNING_RATIO ||
    decompressedUtilization >= FACTORY_STATE_CAPACITY_WARNING_RATIO;
  return Object.freeze({
    status: blocked ? "blocked" : critical ? "critical" : warning ? "warning" : "healthy",
    processed_events: Object.freeze({
      count: processedEventCount,
      limit: MAX_PROCESSED_EVENTS,
      utilization: eventUtilization,
    }),
    issue_body: Object.freeze({
      characters: bodyCharacters,
      source: observed ? "persisted" : "raw_projection",
      raw_projection_characters: rawProjectionCharacters,
      limit: MAX_STATE_ISSUE_BODY_CHARS,
      utilization: bodyUtilization,
      decompressed_bytes: decompressedBytes,
      decompressed_limit: MAX_DECOMPRESSED_STATE_BYTES,
      decompressed_utilization: decompressedUtilization,
    }),
  });
}

// Serialize store instances only within this Node.js process by repository.
// This is not a cross-process fence: callers must provide an independently
// verified coordinator before enabling GitHub Issue intake or concurrent writers.
const repositoryWriteQueues = new Map();

function serializeRepositoryWrite(repository, operation) {
  // GitHub repository names are case-insensitive; normalize the lock key so
  // differently-cased owner/repo inputs cannot bypass the same process lock.
  const queueKey = repository.toLowerCase();
  const previous = repositoryWriteQueues.get(queueKey) ?? Promise.resolve();
  const pending = previous.then(operation);
  const settled = pending.then(() => undefined, () => undefined);
  repositoryWriteQueues.set(queueKey, settled);
  return pending.finally(() => {
    if (repositoryWriteQueues.get(queueKey) === settled) repositoryWriteQueues.delete(queueKey);
  });
}

function migrateLegacyState(legacy) {
  if (!legacy || typeof legacy !== "object" || !legacy.task_failures || typeof legacy.task_failures !== "object") {
    throw new Error("Legacy factory state does not match the supported V1 shape.");
  }
  if (legacy.skipped_issue_numbers !== undefined && !Array.isArray(legacy.skipped_issue_numbers)) {
    throw new Error("Legacy factory skipped issue history is invalid.");
  }
  const skipped = new Set((legacy.skipped_issue_numbers ?? []).map((value) => {
    const issueNumber = Number(value);
    if (!Number.isSafeInteger(issueNumber) || issueNumber < 1) {
      throw new Error("Legacy factory skipped issue history contains an invalid Issue number.");
    }
    return issueNumber;
  }));
  // V1 stored quarantine membership separately from failure counters. Include
  // skipped-only Issues so migration cannot silently discard that history.
  const issueNumbers = new Set([
    ...Object.keys(legacy.task_failures),
    ...Array.from(skipped, String),
  ]);
  const tasks = {};
  for (const issueNumber of issueNumbers) {
    const failures = Math.max(0, Number(legacy.task_failures[issueNumber]) || 0);
    const quarantined = skipped.has(Number(issueNumber)) || failures >= MAX_TASK_FAILURES;
    tasks[issueNumber] = {
      status: quarantined ? "quarantined" : failures > 0 ? "retry_wait" : "queued",
      attempts: failures, failures, candidate_failures: 0, quarantined, next_attempt_at: null,
      last_error: null, last_success_at: null,
    };
  }
  const state = {
    schema_version: 3, state_version: 0,
    updated_at: legacy.updated_at ?? new Date(0).toISOString(),
    system: {
      consecutive_failures: Math.max(0, Number(legacy.consecutive_failures) || 0),
      cooldown_until: legacy.cooldown_until ?? null,
      last_error_code: legacy.last_error ? "LEGACY_ERROR" : null,
      last_error: legacy.last_error ?? null,
      last_failure_at: (Math.max(0, Number(legacy.consecutive_failures) || 0) > 0)
        ? (legacy.updated_at ?? new Date(0).toISOString())
        : null,
      last_success_at: legacy.last_task_success_at ?? null,
    },
    tasks, active_task: null, processed_events: [],
  };
  validateFactoryState(state);
  return state;
}

function decodeState(issue) {
  const body = typeof issue?.body === "string" ? issue.body : "";
  if ([...body.matchAll(STATE_MARKER_START)].length > 1) {
    throw new Error("Factory state Issue contains multiple state markers.");
  }
  const match = STATE_MARKER.exec(body);
  if (!match) throw new Error("Factory state Issue exists but its state marker is missing.");
  let state;
  try {
    if (match[1] && body.length > MAX_STATE_ISSUE_BODY_CHARS) {
      throw new Error("compressed state body exceeds the size limit");
    }
    const decoded = Buffer.from(match[2], "base64");
    // Buffer's base64 decoder is permissive (it silently accepts malformed
    // padding and non-canonical encodings). Reject anything that does not
    // round-trip exactly before trusting the durable state payload.
    if (decoded.toString("base64") !== match[2]) {
      throw new Error("non-canonical base64");
    }
    // Buffer.toString() replaces malformed UTF-8 with U+FFFD. A durable
    // machine-state record must instead reject invalid byte sequences.
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const buffer = match[1] ? gunzipSync(decoded, { maxOutputLength: MAX_DECOMPRESSED_STATE_BYTES }) : decoded;
    state = JSON.parse(decoder.decode(buffer));
  } catch {
    throw new Error(match[1] ? "Factory state Issue contains invalid compressed state." :
      "Factory state Issue contains invalid base64 JSON.");
  }
  if (match[1] && state?.schema_version !== 3) {
    throw new Error("Compressed factory state must use schema version 3.");
  }
  if (state?.schema_version === 3) {
    validateFactoryState(state);
    return { state, migrated: false, compressed: Boolean(match[1]) };
  }
  if (state?.schema_version === 2) {
    // V2 predates last_failure_at. When a breaker is active, the previous
    // failure time is unknowable; use the durable update time as a conservative
    // boundary. Only CI completed after this boundary may reset the breaker.
    const migrated = {
      ...state,
      schema_version: 3,
      system: {
        ...state.system,
        last_failure_at: state.system?.last_failure_at ??
          (state.system?.consecutive_failures > 0 ? state.updated_at : null),
      },
    };
    validateFactoryState(migrated);
    return { state: migrated, migrated: true };
  }
  // Only the original unversioned V1 payload and explicit V1 are migratable.
  // Treating every unknown version as V1 could silently downgrade future
  // schemas and discard fields that this worker does not understand.
  if (state?.schema_version !== undefined && state.schema_version !== 1) {
    throw new Error("Unsupported factory state schema version; refusing downgrade.");
  }
  return { state: migrateLegacyState(state), migrated: true };
}


function assertPersistedState(issue, expectedState, compressed) {
  const decoded = decodeState(issue);
  if (Boolean(decoded.compressed) !== compressed ||
      JSON.stringify(decoded.state) !== JSON.stringify(expectedState)) {
    throw new Error("GitHub state Issue response does not confirm the requested state version and payload.");
  }
  return decoded.state;
}

function encodeBody(state, compressed) {
  const body = encodeFactoryStateIssueBody(state, compressed);
  if (body.length > MAX_STATE_ISSUE_BODY_CHARS) {
    throw new Error(
      "Factory state Issue payload exceeds the 60,000-character safety limit; refusing to write.",
    );
  }
  return body;
}

export function createFactoryStateStore(api, options = {}) {
  if (!api || typeof api.request !== "function") throw new TypeError("A GitHub API client is required.");
  // Callers without the serialized writer queue must leave compression disabled.
  const allowCompressedWrites = options.allowCompressedWrites === true;
  const repository = options.repository;
  if (!isSafeGitHubRepositoryName(repository)) {
    throw new TypeError("A valid repository name is required.");
  }

  let cachedIssueNumber = options.issueNumber === undefined || options.issueNumber === null || options.issueNumber === ""
    ? null
    : Number(options.issueNumber);
  if (cachedIssueNumber !== null && (!Number.isSafeInteger(cachedIssueNumber) || cachedIssueNumber < 1)) {
    throw new TypeError("State Issue number must be a positive integer.");
  }

  let observedBody = null;
  function rememberBody(issue, state) {
    observedBody = { state, characters: issue.body.length };
  }
  function inspectCapacity(state) {
    // A previous observation must not describe a different payload at the same version.
    const persistedBodyCharacters = observedBody?.state === state ? observedBody.characters : undefined;
    return inspectFactoryStateCapacity(state, { persistedBodyCharacters });
  }

  async function findStateIssue() {
    if (cachedIssueNumber !== null) {
      const issue = await api.request("/repos/" + repository + "/issues/" + cachedIssueNumber);
      if (issue?.title !== FACTORY_STATE_ISSUE_TITLE || issue.pull_request) {
        throw new Error("Configured factory state Issue number does not identify the machine-managed state Issue.");
      }
      return issue;
    }
    const found = [];
    for (let page = 1; page <= 100; page += 1) {
      const issues = await api.request("/repos/" + repository + "/issues?state=all&per_page=100&page=" + page);
      if (!Array.isArray(issues)) throw new Error("GitHub returned an invalid Issues page.");
      found.push(...issues.filter((issue) => !issue.pull_request));
      if (issues.length < 100) break;
      if (page === 100) throw new Error("Factory state lookup exceeded the 100-page safety limit.");
    }
    const matches = found.filter((issue) => issue.title === FACTORY_STATE_ISSUE_TITLE);
    if (matches.length > 1) throw new Error("Multiple machine-managed factory state Issues exist; refusing ambiguous writes.");
    cachedIssueNumber = matches[0]?.number ?? null;
    return matches[0] ?? null;
  }

  async function read() {
    const issue = await findStateIssue();
    observedBody = null;
    if (!issue) return { issue: null, state: createInitialFactoryState(), migrated: false };
    const decoded = decodeState(issue);
    rememberBody(issue, decoded.state);
    return { issue, state: decoded.state, migrated: decoded.migrated,
      ...(decoded.compressed ? { compressed: true } : {}) };
  }

  async function write(expectedVersion, nextState) {
    return serializeRepositoryWrite(repository, () => writeUnlocked(expectedVersion, nextState));
  }

  async function writeUnlocked(expectedVersion, nextState) {
    validateFactoryState(nextState);
    if (!Number.isInteger(expectedVersion) || expectedVersion < 0 || nextState.state_version !== expectedVersion + 1) {
      throw new TypeError("State write must advance exactly one version.");
    }
    const current = await read();
    if (current.state.state_version !== expectedVersion) {
      throw new Error("Factory state version conflict: expected " + expectedVersion + ", found " + current.state.state_version + ".");
    }
    if (current.compressed && !allowCompressedWrites) {
      throw new Error("Compressed factory state is read-only until write migration is enabled.");
    }
    const compressed = allowCompressedWrites &&
      (Boolean(current.compressed) || encodeFactoryStateIssueBody(nextState).length > 45_000);
    const body = encodeBody(nextState, compressed);
    if (!current.issue) {
      try {
        const issue = await api.request("/repos/" + repository + "/issues", { method: "POST", body: { title: FACTORY_STATE_ISSUE_TITLE, body } });
        if (!Number.isSafeInteger(issue?.number) || issue.number < 1 || issue.title !== FACTORY_STATE_ISSUE_TITLE) {
          throw new Error("GitHub did not confirm creation of the factory state Issue.");
        }
        assertPersistedState(issue, nextState, compressed);
        rememberBody(issue, nextState);
        cachedIssueNumber = issue.number;
        return { issue, state: nextState, recovered: false, migrated: false, compressed };
      } catch (error) {
        if (error?.rateLimited === true) {
          error.expectedCompressed = compressed;
          throw error;
        }
        let reread;
        try {
          reread = await read();
        } catch (readError) {
          // Preserve the attempted encoding so the controller can reconcile a
          // later successful read-back after this first read transiently fails.
          const failure = readError?.rateLimited === true ? readError
            : error instanceof Error ? error : new Error(String(error));
          failure.expectedCompressed = compressed;
          throw failure;
        }
        if (Boolean(reread.compressed) === compressed && reread.state.state_version === nextState.state_version &&
            JSON.stringify(reread.state) === JSON.stringify(nextState)) {
          return { ...reread, recovered: true, migrated: false, compressed: Boolean(reread.compressed) };
        }
        const failure = error instanceof Error ? error : new Error(String(error));
        failure.expectedCompressed = compressed;
        throw failure;
      }
    }

    try {
      const issue = await api.request("/repos/" + repository + "/issues/" + current.issue.number, { method: "PATCH", body: { body }, retrySafe: true });
      if (!issue || issue.number !== current.issue.number || issue.title !== FACTORY_STATE_ISSUE_TITLE) {
        throw new Error("GitHub did not confirm the expected factory state Issue update.");
      }
      assertPersistedState(issue, nextState, compressed);
      rememberBody(issue, nextState);
      cachedIssueNumber = issue.number;
      return { issue, state: nextState, recovered: false, migrated: false, compressed };
    } catch (error) {
      if (error?.rateLimited === true) {
        error.expectedCompressed = compressed;
        throw error;
      }
      let reread;
      try {
        reread = await read();
      } catch (readError) {
        // Preserve the attempted encoding so the controller can reconcile a
        // later successful read-back after this first read transiently fails.
        const failure = readError?.rateLimited === true ? readError
          : error instanceof Error ? error : new Error(String(error));
        failure.expectedCompressed = compressed;
        throw failure;
      }
      if (Boolean(reread.compressed) === compressed && reread.state.state_version === nextState.state_version &&
          JSON.stringify(reread.state) === JSON.stringify(nextState)) {
        return { ...reread, recovered: true, migrated: false, compressed: Boolean(reread.compressed) };
      }
      const failure = error instanceof Error ? error : new Error(String(error));
      failure.expectedCompressed = compressed;
      throw failure;
    }
  }

  async function migrate() {
    return serializeRepositoryWrite(repository, async () => {
      const current = await read();
      if (!current.migrated) return { ...current, migrated: false };
      const next = { ...current.state, state_version: current.state.state_version + 1, updated_at: new Date().toISOString() };
      try {
        const result = await writeUnlocked(current.state.state_version, next);
        return { ...result, migrated: true };
      } catch (error) {
        if (error?.rateLimited === true) throw error;
        // Another process may have completed the same V1 migration between
        // our read and write. Treat the already-persisted V2 state as success.
        const latest = await read();
        if (!latest.migrated && latest.state.schema_version === 3 && latest.state.state_version >= next.state_version) {
          return { ...latest, migrated: true, recovered: true };
        }
        throw error;
      }
    });
  }

  return Object.freeze({ read, write, migrate, inspectCapacity, getStateIssueNumber: () => cachedIssueNumber });
}
