#!/usr/bin/env node
/**
 * Launch the app from source (`npm run app`), the right way for each system:
 *
 * - macOS: scripts/run-app.sh, through LaunchServices (`open`) and the vendor/<Name>.app bundle, so the
 *   Microphone and "System Audio Recording" permissions belong to the app and not to the terminal.
 * - Windows: Electron directly, with this repo as the app. Permissions there are not tied to the process that
 *   launched it (the microphone follows Settings → Privacy; loopback needs none), so no bundle is needed.
 *   <PREFIX>_SCREENSHOT_SCALE=2 renders at that device scale factor, as on macOS.
 */
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

if (process.platform === "darwin") {
  const r = spawnSync(path.join(ROOT, "scripts", "run-app.sh"), process.argv.slice(2), { stdio: "inherit", cwd: ROOT });
  process.exit(r.status ?? 1);
}

const require = createRequire(import.meta.url);
/** The electron package's main export is the path of its binary. */
const electron = /** @type {string} */ (require("electron"));
const prefix = require("../package.json").name.toUpperCase();

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE; // set, Electron would start as plain Node
const scale = env[`${prefix}_SCREENSHOT_SCALE`];
const switches = scale ? [`--force-device-scale-factor=${scale}`] : [];

const child = spawn(electron, [...switches, ROOT, ...process.argv.slice(2)], { stdio: "inherit", env, cwd: ROOT });
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
