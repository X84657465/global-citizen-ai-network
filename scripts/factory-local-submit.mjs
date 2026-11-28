import { randomUUID } from "node:crypto";
import { linkSync, lstatSync, readFileSync, readSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { LOCAL_FACTORY_SPOOL_KEY } from "../lib/agent-factory-local-spool-contract.mjs";
import { validateLocalFactoryTask } from "../lib/agent-factory-local-adapter.mjs";

try {
  const [key, ...extra] = process.argv.slice(2);
  const directory = process.env.GCAN_FACTORY_SPOOL_DIR;
  if (!LOCAL_FACTORY_SPOOL_KEY.test(key ?? "") || extra.length || !directory || !isAbsolute(directory)) {
    throw new Error("Set GCAN_FACTORY_SPOOL_DIR and pass one task key. Provide the manifest on stdin.");
  }
  const maxManifestBytes = 32 * 1024;
  const input = Buffer.allocUnsafe(maxManifestBytes + 1);
  let inputBytes = 0;
  while (inputBytes < input.length) {
    const count = readSync(0, input, inputBytes, input.length - inputBytes, null);
    if (count === 0) break;
    inputBytes += count;
  }
  if (inputBytes > maxManifestBytes) throw new Error("Manifest exceeds 32 KiB.");
  const bytes = input.subarray(0, inputBytes);
  const manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (!manifest || Object.keys(manifest).sort().join(",") !== "oracle_files,schema_version,task" ||
      manifest.schema_version !== 1 || !Array.isArray(manifest.oracle_files) || !manifest.oracle_files.length) {
    throw new Error("Manifest requires schema_version 1, task and oracle_files.");
  }
  validateLocalFactoryTask(manifest.task);
  const temporary = join(directory, "." + randomUUID() + ".tmp");
  const destination = join(directory, key + ".json");
  writeFileSync(temporary, bytes, { flag: "wx", mode: 0o600 });
  try {
    linkSync(temporary, destination);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const existing = lstatSync(destination);
    if (!existing.isFile() || existing.size !== bytes.length || !readFileSync(destination).equals(bytes)) {
      throw new Error("Task key is already in use. Use a new key for changed content.");
    }
  } finally {
    rmSync(temporary);
  }
  console.log(JSON.stringify({ state: "submitted", task_id: "local-spool-" + key }));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
