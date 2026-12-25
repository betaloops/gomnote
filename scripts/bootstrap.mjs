#!/usr/bin/env node
/**
 * Everything `npm run app` needs before building, so a fresh clone only takes `npm run app`:
 * checks the tools, installs npm packages, builds whisper-server, llama-server and mic-watch (optional: a failed build only warns).
 * Each step is skipped when already done; a binary is rebuilt when its pinned tag (or mic-watch's source) changes.
 * Models are not downloaded here: the app does it (onboarding, then every launch).
 *
 * Windows: git, CMake and Visual Studio Build Tools (C++) are needed, the Vulkan SDK is optional (setup-native.mjs);
 * whatever is missing is offered for install with winget (windows-tools.mjs). Only Node.js must be there first.
 * mic-watch is tools/mic-watch/build.sh (Swift) on macOS and tools/mic-watch/build-windows.mjs (C++) on Windows, which also
 * builds tools/audio-convert (macOS has `afconvert`).
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureWindowsTools } from "./windows-tools.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(ROOT);
const WIN = process.platform === "win32";
const MAC = process.platform === "darwin";

function die(msg) {
  console.error(msg);
  process.exit(1);
}

/**
 * Run and stop on failure. `shell` only for npm on Windows: it is npm.cmd there, which only a shell starts;
 * anything else goes without, since node.exe usually sits under "C:\Program Files" and the shell splits at the space.
 */
function run(cmd, args, shell = false) {
  const r = spawnSync(cmd, args, { stdio: "inherit", shell });
  if (r.error) die(`${cmd}: ${r.error.message}`);
  if (r.status !== 0) process.exit(r.status ?? 1);
}

if (MAC) {
  if (process.arch !== "arm64") die("Gomnote needs a Mac with Apple Silicon.");
  if (spawnSync("xcode-select", ["-p"], { stdio: "ignore" }).status !== 0)
    die("Xcode Command Line Tools are missing: xcode-select --install");
} else if (WIN) {
  if (process.arch !== "x64") die("Gomnote on Windows needs an x64 PC.");
} else {
  die("Gomnote runs on macOS (Apple Silicon) and Windows (x64).");
}
if (Number(process.versions.node.split(".")[0]) < 22) die(`Node.js ≥ 22 is needed (found ${process.version}).`);
if (WIN && !(await ensureWindowsTools())) process.exit(1);

// npm packages: on a fresh clone, and again when package-lock.json changes (e.g. after git pull).
const mark = path.join("node_modules", ".package-lock.json");
if (!fs.existsSync(mark) || fs.statSync("package-lock.json").mtimeMs > fs.statSync(mark).mtimeMs) {
  console.log("Installing npm packages…");
  run("npm", ["install"], WIN);
  const now = new Date();
  fs.utimesSync(mark, now, now);
}

run(process.execPath, ["scripts/setup-native.mjs", "whisper", "--if-needed"]);
run(process.execPath, ["scripts/setup-native.mjs", "llama", "--if-needed"]);
// mic-watch only powers meeting detection: a failed build (e.g. a broken Swift toolchain) must not keep the app from opening.
// build.sh writes to a temp file first, so an older vendor/mic-watch stays in place and keeps working.
// The compiler's own output (hundreds of lines) goes to a log; the terminal gets the cause and the commands that fix it.
if (MAC) {
  const log = path.join("vendor", "mic-watch-build.log");
  fs.mkdirSync("vendor", { recursive: true });
  const fd = fs.openSync(log, "w");
  const r = spawnSync("./tools/mic-watch/build.sh", ["--if-needed"], { stdio: ["inherit", "ignore", fd] });
  fs.closeSync(fd);
  if (r.status !== 0) spawnSync("./scripts/swift-doctor.sh", [log], { stdio: ["inherit", 2, 2] });
  else fs.rmSync(log, { force: true });
} else if (WIN) {
  // Same rule for both helpers; MSBuild prints its errors on stdout, so both streams go to the log, and its last lines to the terminal.
  for (const [name, what, without] of [
    ["mic-watch", "meeting detection", "without meeting detection"],
    ["audio-convert", "m4a/mp3 import, recording export", "but cannot read m4a/mp3 files or export recordings"],
  ]) {
    const script = path.join("tools", name, "build-windows.mjs");
    if (spawnSync(process.execPath, [script, "--check"]).status === 0) continue;
    console.log(`Building ${name} (${what})…`);
    const log = path.join("vendor", `${name}-build.log`);
    fs.mkdirSync("vendor", { recursive: true });
    const fd = fs.openSync(log, "w");
    const r = spawnSync(process.execPath, [script, "--if-needed"], { stdio: ["inherit", fd, fd] });
    fs.closeSync(fd);
    if (r.status === 0) fs.rmSync(log, { force: true });
    else {
      const tail = fs.readFileSync(log, "utf8").trim().split(/\r?\n/).slice(-15).join("\n");
      console.warn(`\n${tail}\n\n${name} did not build: the app opens ${without}. Full output: ${log}`);
    }
  }
}
