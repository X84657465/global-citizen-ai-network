const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const output = path.join(__dirname, ".build", "server");
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "gcan-desktop-build-"));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(PATH|SystemRoot|WINDIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|TMP|TEMP|TMPDIR|npm_config_cache|https?_proxy|no_proxy|NODE_EXTRA_CA_CERTS)$/i.test(key)
));
env.NEXT_TELEMETRY_DISABLED = "1";

try {
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0");
  const allowed = /^(?:(?:app|components|lib|public|versions)\/|(?:middleware\.ts|next-env\.d\.ts|next\.config\.ts|tsconfig\.json|package\.json|package-lock\.json)$)/;
  for (const file of tracked) {
    if (!allowed.test(file) || file.split("/").some((part) => part.startsWith("."))) continue;
    const source = path.join(root, file);
    if (!fs.lstatSync(source).isFile()) throw new Error("Desktop build source is not a regular file: " + file);
    const destination = path.join(temporary, file);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(source, destination);
  }
  const configPath = path.join(temporary, "next.config.ts");
  const config = fs.readFileSync(configPath, "utf8");
  const marker = "const nextConfig: NextConfig = {";
  if (!config.includes(marker)) throw new Error("Unable to locate the Next.js desktop build configuration.");
  fs.writeFileSync(configPath, config.replace(marker, marker + '\n  output: "standalone",\n  experimental: { cpus: 2 },'));

  const npmArgs = ["ci", "--no-audit", "--no-fund"];
  if (process.platform === "win32") {
    execFileSync(process.env.ComSpec || "cmd.exe", ["/d", "/c", "npm", ...npmArgs], {
      cwd: temporary, env, stdio: "inherit",
    });
  } else {
    execFileSync("npm", npmArgs, { cwd: temporary, env, stdio: "inherit" });
  }
  execFileSync(process.execPath, ["node_modules/next/dist/bin/next", "build"], { cwd: temporary, env, stdio: "inherit" });

  const standalone = path.join(temporary, ".next", "standalone");
  const entry = path.join(standalone, "server.js");
  const server = fs.readFileSync(entry, "utf8");
  const portDefault = "const currentPort = parseInt(process.env.PORT, 10) || 3000";
  const startContinuation = "}).catch((err) => {";
  if (!server.includes(portDefault) || !server.includes(startContinuation)) {
    throw new Error("The generated Next.js entry has changed. Verify desktop startup before packaging.");
  }
  fs.writeFileSync(entry, server.replace(portDefault, "const currentPort = 0")
    .replace(startContinuation, `}).then(() => {
  const ready = { type: 'gcan-ready', port: Number(process.env.PORT) }
  process.parentPort?.postMessage(ready)
  process.send?.(ready)
}).catch((err) => {`));

  fs.cpSync(path.join(temporary, ".next", "static"), path.join(standalone, ".next", "static"), { recursive: true });
  fs.cpSync(path.join(temporary, "public"), path.join(standalone, "public"), { recursive: true });
  function assertNoEnvironmentFiles(directory) {
    for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
      if (/^\.env(?:\.|$)/i.test(item.name)) throw new Error("Environment file detected in the desktop bundle.");
      if (item.isDirectory()) assertNoEnvironmentFiles(path.join(directory, item.name));
    }
  }
  assertNoEnvironmentFiles(standalone);
  fs.rmSync(output, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.cpSync(standalone, output, { recursive: true, verbatimSymlinks: true });
  console.log("Built the desktop production server at " + output);
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
