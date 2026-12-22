#!/usr/bin/env node
/**
 * npm postinstall: download Electron's binary (the package's install-electron), unless
 * ELECTRON_SKIP_BINARY_DOWNLOAD is set (CI jobs that never start Electron). A script rather than a shell
 * one-liner: npm runs scripts with cmd.exe on Windows.
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";

if (process.env.ELECTRON_SKIP_BINARY_DOWNLOAD) process.exit(0);
const require = createRequire(import.meta.url);
const install = path.join(path.dirname(require.resolve("electron/package.json")), "install.js");
const r = spawnSync(process.execPath, [install], { stdio: "inherit" });
process.exit(r.status ?? 1);
