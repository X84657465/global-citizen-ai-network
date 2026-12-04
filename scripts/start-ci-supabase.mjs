import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { redactSupabaseStartOutput } from "./redact-supabase-start-output.mjs";

const fields = [["api", "port"], ["db", "port"], ["db", "shadow_port"]];
const startArgs = ["start", "-x", "studio,imgproxy,edge-runtime,logflare,vector,supavisor,mailpit"];

function rewriteField(config, section, key, transform) {
  const sectionPattern = new RegExp("^\\[" + section + "\\] *\\r?\\n([\\s\\S]*?)(?=^\\[|(?![\\s\\S]))", "gm");
  const sections = [...config.matchAll(sectionPattern)];
  if (sections.length !== 1) throw new Error("Unrecognized isolated Supabase config section.");
  const entry = sections[0];
  const field = new RegExp("^(\\s*" + key + "\\s*=\\s*)(\\d+)([ \\t]*\\r?)$", "gm");
  const matches = [...entry[1].matchAll(field)];
  if (matches.length !== 1) throw new Error("Unrecognized isolated Supabase port setting.");
  const replacement = entry[1].replace(field, (_, prefix, value, suffix) => prefix + transform(Number(value)) + suffix);
  return config.slice(0, entry.index) + entry[0].slice(0, entry[0].length - entry[1].length) +
    replacement + config.slice(entry.index + entry[0].length);
}

export function readCiPortConfig(config, runId) {
  if (!/^[1-9][0-9]{0,17}$/.test(runId ?? "")) throw new Error("A valid CI run ID is required.");
  const ids = [...config.matchAll(/^project_id[ \t]*=[ \t]*"([^"]+)"[ \t]*\r?$/gm)];
  const projectId = "gcan-ci-" + runId;
  if (ids.length !== 1 || ids[0][1] !== projectId || ids[0].index > config.indexOf("[api]")) {
    throw new Error("Refusing to start or clean a Supabase project outside this CI run.");
  }
  const ports = [];
  for (const [section, key] of fields) rewriteField(config, section, key, value => (ports.push(value), value));
  if (!ports.every((port, index) => Number.isSafeInteger(port) && port >= 20000 && port < 40000 &&
      port === ports[0] + index)) throw new Error("Invalid isolated Supabase port block.");
  return { projectId, ports };
}

export function hasAllocatedBindConflict(output, ports) {
  const lines = String(output ?? "").split(/\r?\n/);
  const fatal = lines.filter(line => /failed to bind host port/i.test(line));
  // Do not turn an explicit migration or database-test failure into an
  // infrastructure retry. Registry-only failures also cannot satisfy the bind predicate.
  if (lines.some(line => /(?:migration.*(?:failed|error)|(?:failed|error).*migration|SQLSTATE\b|pgTAP.*fail)/i.test(line))) return false;
  return fatal.length === 1 && /failed to start docker container|driver failed programming external connectivity/i.test(fatal[0]) &&
    ports.includes(Number(/failed to bind host port (?:0\.0\.0\.0|127\.0\.0\.1|\[::\]):([0-9]+)\/tcp: address already in use\b/i.exec(fatal[0])?.[1]));
}

export async function startIsolatedSupabase({config, runId, run, pickPorts, saveConfig, report}) {
  const {projectId, ports} = readCiPortConfig(config, runId);
  const start = async () => {
    const result = await run(startArgs);
    report(redactSupabaseStartOutput(result.output));
    return result;
  };
  const first = await start();
  if (first.status === 0) return;
  if (!hasAllocatedBindConflict(first.output, ports)) throw new Error("Supabase startup or migration application failed.");
  const next = await pickPorts(ports);
  if (!Array.isArray(next) || next.length !== fields.length ||
      !next.every((port, index) => Number.isSafeInteger(port) && port >= 20000 && port < 40000 &&
        !ports.includes(port) && port === next[0] + index)) throw new Error("Invalid replacement Supabase port block.");
  const stopped = await run(["stop", "--no-backup", "--project-id", projectId]);
  report(redactSupabaseStartOutput(stopped.output));
  if (stopped.status !== 0) throw new Error("Isolated Supabase cleanup failed; startup was not retried.");
  let updated = config;
  for (const [index, [section, key]] of fields.entries()) updated = rewriteField(updated, section, key, () => next[index]);
  await saveConfig(updated);
  report("Allocated Supabase port was occupied; retrying once on a new isolated port block.");
  if ((await start()).status !== 0) throw new Error("Supabase startup or migration application failed after port reselection.");
}

async function unused(port) {
  return new Promise(resolve => {
    const listener = net.createServer();
    listener.once("error", () => resolve(false));
    listener.listen(port, "0.0.0.0", () => listener.close(() => resolve(true)));
  });
}

async function pickReplacement(ports) {
  for (let offset = 1; offset <= 500; offset++) {
    const candidate = 20000 + ((ports[0] - 20000 + 7 * offset) % 19998);
    const next = [candidate, candidate + 1, candidate + 2];
    if (!next.some(port => ports.includes(port)) && (await Promise.all(next.map(unused))).every(Boolean)) return next;
  }
  throw new Error("No replacement Supabase port block is available.");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const path = "supabase/config.toml";
  try {
    await startIsolatedSupabase({
      config: readFileSync(path, "utf8"), runId: process.env.GITHUB_RUN_ID,
      run(args) {
        const child = spawnSync("supabase", args, {encoding: "utf8", maxBuffer: 8 * 1024 * 1024});
        if (child.error || !Number.isInteger(child.status)) throw new Error("Could not collect bounded Supabase CLI output.");
        return {status: child.status, output: (child.stdout ?? "") + "\n" + (child.stderr ?? "")};
      },
      pickPorts: pickReplacement,
      saveConfig: text => writeFileSync(path, text, "utf8"),
      report: text => { if (text) process.stdout.write(text + "\n"); },
    });
  } catch (error) {
    // Never include child buffers or any unredacted subprocess diagnostics.
    console.error(error instanceof Error ? error.message : "Isolated Supabase startup failed.");
    process.exitCode = 1;
  }
}
