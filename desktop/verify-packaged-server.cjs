const assert = require("node:assert/strict");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");

module.exports = ({ appOutDir }) => {
  const directory = path.join(appOutDir, "resources", "factory-server");
  const entry = path.join(directory, "server.js");
  assert.ok(fs.existsSync(entry), "Packaged Factory entrypoint is missing.");
  const resolve = createRequire(entry).resolve;
  for (const name of ["next", "react", "sharp"]) {
    assert.ok(resolve(name).startsWith(directory + path.sep), "Packaged dependency is missing: " + name);
  }
  const sharp = path.join(directory, "node_modules", "@img", "sharp-win32-x64", "lib");
  assert.ok(fs.readdirSync(sharp).some((file) => file.endsWith(".node")), "Packaged Windows Sharp binary is missing.");
};
