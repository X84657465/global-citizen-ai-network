const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const source = path.join(__dirname, ".build", "server");
const target = path.join(__dirname, ".build", "windows-server");
assert.ok(fs.existsSync(path.join(source, "server.js")), "Build the production server before packaging.");
fs.rmSync(target, { recursive: true, force: true });
fs.cpSync(source, target, { recursive: true, verbatimSymlinks: true });

const nativeModules = path.join(target, "node_modules", "@img");
const windowsSharp = "sharp-win32-x64";
if (fs.existsSync(path.join(target, "node_modules", "sharp"))) {
  fs.mkdirSync(nativeModules, { recursive: true });
  for (const entry of fs.readdirSync(nativeModules)) {
    if ((entry.startsWith("sharp-") && entry !== windowsSharp) && entry !== "sharp-wasm32") {
      fs.rmSync(path.join(nativeModules, entry), { recursive: true, force: true });
    }
  }
  if (!fs.existsSync(path.join(nativeModules, windowsSharp))) {
    const lock = require("../package-lock.json").packages["node_modules/@img/" + windowsSharp];
    assert.ok(lock && /^sha512-/.test(lock.integrity), "Windows Sharp binary must be pinned in the root lockfile.");
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "gcan-windows-native-"));
    try {
      const args = ["pack", "--json", "--ignore-scripts", "@img/" + windowsSharp + "@" + lock.version];
      const report = process.platform === "win32"
        ? execFileSync(process.env.ComSpec || "cmd.exe", ["/d", "/c", "npm", ...args], { cwd: temporary, encoding: "utf8" })
        : execFileSync("npm", args, { cwd: temporary, encoding: "utf8" });
      const [{ filename }] = JSON.parse(report);
      const tarball = path.join(temporary, path.basename(filename));
      assert.equal("sha512-" + createHash("sha512").update(fs.readFileSync(tarball)).digest("base64"), lock.integrity);
      const destination = path.join(nativeModules, windowsSharp);
      fs.mkdirSync(destination);
      execFileSync("tar", ["-xzf", tarball, "-C", destination, "--strip-components=1"]);
    } finally {
      fs.rmSync(temporary, { recursive: true, force: true });
    }
  }
  const windowsLibraries = path.join(nativeModules, windowsSharp, "lib");
  assert.ok(fs.readdirSync(windowsLibraries).some((name) => name.endsWith(".node")), "Windows Sharp binary missing from server bundle.");
}
