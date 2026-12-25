#!/usr/bin/env node
/** `npm run release`: the installer for the system this runs on. macOS: release.sh (.dmg). Windows: release-windows.mjs (setup .exe). */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const [cmd, first] =
  process.platform === "win32" ? [process.execPath, [path.join(here, "release-windows.mjs")]] : [path.join(here, "release.sh"), []];
const r = spawnSync(cmd, [...first, ...args], { stdio: "inherit" });
if (r.error) console.error(r.error.message);
process.exit(r.status ?? 1);
