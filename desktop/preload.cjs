const { contextBridge } = require("electron");

contextBridge.exposeInMainWorld("gcanDesktop", Object.freeze({
  platform: process.platform,
  versions: Object.freeze({
    electron: process.versions.electron,
    node: process.versions.node,
    chrome: process.versions.chrome,
  }),
}));
