const { app, BrowserWindow, shell } = require("electron");
const { spawn } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const path = require("node:path");

const projectRoot = path.resolve(__dirname, "..");
const host = "127.0.0.1";
const port = Number(process.env.GCAN_FACTORY_PORT || 3100);
const factoryUrl = `http://${host}:${port}/factory`;
let serverProcess;
let mainWindow;
let stopping = false;

function startFactoryServer() {
  const isWindows = process.platform === "win32";
  const command = isWindows ? "cmd.exe" : "npm";
  const args = isWindows
    ? ["/d", "/s", "/c", "npm run dev -- --hostname 127.0.0.1 --port " + port]
    : ["run", "dev", "--", "--hostname", host, "--port", String(port)];

  serverProcess = spawn(command, args, {
    cwd: projectRoot,
    windowsHide: true,
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, HOSTNAME: host, PORT: String(port) },
  });
  serverProcess.stdout.on("data", (chunk) => process.stdout.write("[factory] " + chunk));
  serverProcess.stderr.on("data", (chunk) => process.stderr.write("[factory] " + chunk));
  serverProcess.once("error", (error) => {
    console.error("Unable to start the existing Next.js Factory app:", error);
  });
  serverProcess.once("exit", (code, signal) => {
    if (!stopping && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("factory-server-exited", { code, signal });
    }
  });
}

async function waitForFactoryServer(timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    if (serverProcess?.exitCode !== null && serverProcess?.exitCode !== undefined) {
      throw new Error("Factory web server exited before becoming ready (code " + serverProcess.exitCode + ").");
    }
    try {
      const response = await fetch(`http://${host}:${port}/factory`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (response.ok) return;
      lastError = new Error("Factory server returned HTTP " + response.status);
    } catch (error) {
      lastError = error;
    }
    await delay(500);
  }
  throw new Error("Factory web server did not become ready within " + timeoutMs + "ms: " + String(lastError));
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 980,
    minHeight: 680,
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

  mainWindow.once("ready-to-show", () => mainWindow.show());
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    const destination = new URL(url);
    const localOrigin = new URL(factoryUrl).origin;
    const isFactoryRoute = destination.origin === localOrigin &&
      (destination.pathname === "/factory" || destination.pathname.startsWith("/factory/"));
    if (!isFactoryRoute) event.preventDefault();
  });
  mainWindow.loadURL(factoryUrl);
}

function stopFactoryServer() {
  stopping = true;
  if (!serverProcess || serverProcess.killed) return;
  if (process.platform === "win32" && serverProcess.pid) {
    spawn("taskkill.exe", ["/pid", String(serverProcess.pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore",
    });
  } else {
    serverProcess.kill("SIGTERM");
  }
}

app.whenReady().then(async () => {
  startFactoryServer();
  try {
    await waitForFactoryServer();
    createWindow();
  } catch (error) {
    console.error(error);
    app.quit();
  }
});

app.on("before-quit", stopFactoryServer);
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0 && serverProcess && !serverProcess.killed) createWindow();
});
