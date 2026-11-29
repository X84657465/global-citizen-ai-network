const { app, BrowserWindow, dialog, shell, utilityProcess } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const host = "127.0.0.1";
const smoke = process.argv.includes("--gcan-desktop-smoke");
let server;
let window;
let closing = false;
let logPath;

function log(message) {
  const line = "[" + new Date().toISOString() + "] " + String(message).trimEnd() + "\n";
  if (logPath) {
    try {
      fs.appendFileSync(logPath, line);
    } catch {
      console.error("Unable to write the Factory desktop log.");
      logPath = undefined;
    }
  }
  if (smoke) process.stdout.write(line);
}

function startFactoryServer() {
  const directory = app.isPackaged
    ? path.join(process.resourcesPath, "factory-server")
    : path.join(__dirname, ".build", "server");
  const entry = path.join(directory, "server.js");
  if (!fs.existsSync(entry)) throw new Error("Production Factory server missing. Run npm --prefix desktop run build:server.");
  const allowed = /^(PATH|SystemRoot|WINDIR|TEMP|TMP|TMPDIR|USERPROFILE|HOME)$/i;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.test(key)));
  const child = utilityProcess.fork(entry, [], {
    cwd: directory,
    env: { ...env, NODE_ENV: "production", HOSTNAME: host, NEXT_TELEMETRY_DISABLED: "1" },
    serviceName: "GCAN Factory",
    stdio: "pipe",
  });
  server = child;
  child.stdout.on("data", log);
  child.stderr.on("data", log);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Factory server did not become ready within 45 seconds.")), 45_000);
    child.on("message", (message) => {
      if (message?.type !== "gcan-ready" || !Number.isInteger(message.port) || message.port < 1 || message.port > 65535) return;
      clearTimeout(timer);
      resolve("http://" + host + ":" + message.port + "/factory");
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      if (server === child) server = null;
      if (closing) return;
      reject(new Error("Factory server exited with code " + code + "."));
      if (window) handleFailure(new Error("Factory server stopped with code " + code + "."));
    });
  });
}

function openExternal(value) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password) {
      shell.openExternal(url.href).catch(log);
    }
  } catch {
    // Ignore malformed renderer navigation.
  }
}

async function createWindow(factoryUrl) {
  window = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 800,
    minHeight: 600,
    title: "GCAN Factory Commander",
    backgroundColor: "#101827",
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  if (!smoke) window.once("ready-to-show", () => window?.show());
  const localOrigin = new URL(factoryUrl).origin;
  function permitted(value) {
    try {
      const url = new URL(value);
      return url.origin === localOrigin && (url.pathname === "/factory" || url.pathname.startsWith("/factory/"));
    } catch {
      return false;
    }
  }
  const contents = window.webContents;
  contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  contents.session.setPermissionCheckHandler(() => false);
  contents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (!permitted(url)) {
      event.preventDefault();
      openExternal(url);
    }
  });
  contents.on("will-redirect", (event, url) => {
    if (!permitted(url)) event.preventDefault();
  });
  await window.loadURL(factoryUrl);
  if (smoke) {
    const rendered = await contents.executeJavaScript(
      "Boolean(document.querySelector('main') && document.body.innerText.includes('AGENT FACTORY') && window.gcanDesktop && typeof require === 'undefined')",
    );
    if (!rendered) throw new Error("Rendered Factory page or sandbox bridge check failed.");
    log("GCAN_DESKTOP_SMOKE_PASS " + factoryUrl + " PID=" + server.pid);
    app.quit();
  }
}

function handleFailure(error) {
  if (closing) return;
  log(error.stack ?? error);
  if (!smoke) dialog.showErrorBox("GCAN Factory Commander", error.message + (logPath ? "\n\nLog: " + logPath : ""));
  process.exitCode = 1;
  app.quit();
}

if (smoke && path.isAbsolute(process.env.GCAN_DESKTOP_SMOKE_PROFILE ?? "")) {
  app.setPath("userData", process.env.GCAN_DESKTOP_SMOKE_PROFILE);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!window || window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.whenReady().then(async () => {
    logPath = path.join(app.getPath("userData"), "factory-desktop.log");
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    if (fs.existsSync(logPath) && fs.statSync(logPath).size > 1_000_000) {
      fs.renameSync(logPath, logPath + ".previous");
    }
    await createWindow(await startFactoryServer());
  }).catch(handleFailure);
}

app.on("before-quit", (event) => {
  if (closing && server) {
    event.preventDefault();
    return;
  }
  closing = true;
  if (!server) return;
  event.preventDefault();
  const child = server;
  child.once("exit", () => app.quit());
  child.kill();
});
app.on("window-all-closed", () => app.quit());
app.on("will-quit", () => {
  if (process.exitCode) app.exit(process.exitCode);
});
