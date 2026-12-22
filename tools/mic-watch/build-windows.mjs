#!/usr/bin/env node
/**
 * Build the Windows mic-watch (windows/main.cpp, C++ + WASAPI) into vendor/mic-watch.exe, with CMake and the
 * Visual Studio C++ tools that whisper and llama need anyway (scripts/windows-tools.mjs). macOS: build.sh.
 *
 * --if-needed: do nothing when vendor/mic-watch.exe was built from these sources (vendor/mic-watch.src = their hash);
 *   used by `npm run app`.
 * --check: only tell, by the exit code, whether it is (0) or not (1).
 */
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const self = fileURLToPath(import.meta.url);
const here = path.dirname(self);
const root = path.resolve(here, "../..");
const src = path.join(here, "windows");
const vendor = path.join(root, "vendor");
const bin = path.join(vendor, "mic-watch.exe");
const stamp = path.join(vendor, "mic-watch.src");
const build = path.join(vendor, "mic-watch-build");

function die(msg) {
  console.error(msg);
  process.exit(1);
}

const hash = crypto.createHash("sha256");
for (const f of [path.join(src, "main.cpp"), path.join(src, "CMakeLists.txt"), self]) hash.update(fs.readFileSync(f));
const want = hash.digest("hex");
const upToDate = () => fs.existsSync(bin) && fs.existsSync(stamp) && fs.readFileSync(stamp, "utf8").trim() === want;

const flag = process.argv[2];
if (flag === "--check") process.exit(upToDate() ? 0 : 1);
if (flag === "--if-needed" && upToDate()) process.exit(0);
if (process.platform !== "win32") die("build-windows.mjs builds the Windows helper; on macOS use tools/mic-watch/build.sh.");

function run(cmd, args) {
  const r = spawnSync(cmd, args, { stdio: "inherit" });
  if (r.error) die(`${cmd}: ${r.error.message}`);
  if (r.status !== 0) process.exit(r.status ?? 1);
}

console.log("Building mic-watch…");
fs.mkdirSync(vendor, { recursive: true });
fs.rmSync(build, { recursive: true, force: true });
run("cmake", ["-S", src, "-B", build]);
run("cmake", ["--build", build, "--config", "Release"]);
// Visual Studio (multi-config) puts it in Release/, Ninja/NMake in the build folder itself.
const built = [path.join(build, "Release", "mic-watch.exe"), path.join(build, "mic-watch.exe")].find((f) => fs.existsSync(f));
if (!built) die(`Build finished but mic-watch.exe is missing in ${build}.`);

// A running exe cannot be overwritten on Windows, but it can be renamed: the app may be running the old one.
try {
  fs.copyFileSync(built, bin);
} catch {
  const old = `${bin}.old`;
  try {
    fs.rmSync(old, { force: true });
    fs.renameSync(bin, old);
    fs.copyFileSync(built, bin);
  } catch (e) {
    die(`Cannot replace ${bin} (${e.code}): quit the app and run this again.`);
  }
}
fs.writeFileSync(stamp, `${want}\n`);
fs.rmSync(build, { recursive: true, force: true });
console.log(bin);
