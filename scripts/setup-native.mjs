#!/usr/bin/env node
/**
 * Build whisper.cpp or llama.cpp (both MIT) from a pinned tag, into vendor/<repo>/build/bin:
 *   node scripts/setup-native.mjs whisper   → whisper-server (ASR)                (npm run setup:whisper)
 *   node scripts/setup-native.mjs llama     → llama-server (local LLM: summary)    (npm run setup:llama)
 *
 * Backend:
 *   macOS    Metal only: Core ML was measured and dropped (CLAUDE.md, additional architecture decision #4).
 *   Windows  Vulkan when the Vulkan SDK is installed (VULKAN_SDK set), else CPU only. GOMNOTE_GGML_BACKEND=cpu|vulkan
 *            forces one (to compare them). CUDA is not offered: its runtime's license is outside the whitelist.
 *            ggml's backends are separate .dll files beside the .exe, picked when it starts: a PC without a Vulkan driver
 *            runs on the CPU (linked in, the program would not start there), with the code for its own CPU, not for the
 *            one of the machine that built it. What runs from source is so what the installer ships.
 *
 * --if-needed: do nothing when the binary exists and was built from this tag and backend (bin/<name>.tag); used by `npm run app`.
 * --check: only tell, by the exit code, whether it is (0) or not (1); used by release.sh.
 * WHISPER_TAG / LLAMA_TAG override the pinned tag.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WIN = process.platform === "win32";
const MAC = process.platform === "darwin";
/** Oldest macOS the binaries run on. Unset, it is the macOS of the build machine and the app fails on older ones.
 * Same value in tools/mic-watch/build.sh and release.sh (which checks it). */
const MIN_MACOS = "14.0";

const TARGETS = {
  whisper: {
    tag: process.env.WHISPER_TAG || "v1.9.6",
    repo: "https://github.com/ggml-org/whisper.cpp",
    dir: "whisper.cpp",
    bin: "whisper-server",
    flags: ["-DWHISPER_BUILD_EXAMPLES=ON", "-DWHISPER_BUILD_TESTS=OFF", "-DWHISPER_SDL2=OFF", "-DWHISPER_FFMPEG=OFF"],
  },
  llama: {
    tag: process.env.LLAMA_TAG || "b12699",
    repo: "https://github.com/ggml-org/llama.cpp",
    dir: "llama.cpp",
    bin: "llama-server",
    // No curl (models are downloaded and hash-checked by our own registry). No OpenSSL: the server only speaks
    // HTTP on 127.0.0.1, and CMake would link Homebrew's, which users do not have.
    flags: ["-DLLAMA_CURL=OFF", "-DLLAMA_OPENSSL=OFF", "-DLLAMA_BUILD_TESTS=OFF", "-DLLAMA_BUILD_EXAMPLES=OFF", "-DLLAMA_BUILD_SERVER=ON"],
  },
};

function die(msg) {
  console.error(msg);
  process.exit(1);
}

/** ggml backend for this machine: what the binary is built with, and part of the stamp (changing it rebuilds). */
function backend() {
  if (MAC) return "metal";
  const forced = process.env.GOMNOTE_GGML_BACKEND;
  if (forced) {
    if (forced !== "cpu" && forced !== "vulkan") die(`GOMNOTE_GGML_BACKEND must be cpu or vulkan (got ${forced})`);
    return forced;
  }
  return process.env.VULKAN_SDK ? "vulkan" : "cpu";
}

function backendFlags(b) {
  if (b === "metal")
    return [`-DCMAKE_OSX_DEPLOYMENT_TARGET=${MIN_MACOS}`, "-DBUILD_SHARED_LIBS=OFF", "-DGGML_METAL=ON", "-DGGML_METAL_EMBED_LIBRARY=ON"];
  // No OpenMP: ggml's own threads, as on macOS, and one library less to ship.
  const flags = ["-DBUILD_SHARED_LIBS=ON", "-DGGML_BACKEND_DL=ON", "-DGGML_CPU_ALL_VARIANTS=ON", "-DGGML_NATIVE=OFF", "-DGGML_OPENMP=OFF"];
  return b === "vulkan" ? [...flags, "-DGGML_VULKAN=ON"] : flags;
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: "inherit", ...opts });
  if (r.error) die(`${cmd}: ${r.error.message}`);
  if (r.status !== 0) process.exit(r.status ?? 1);
}

function has(cmd) {
  return !spawnSync(cmd, ["--version"], { stdio: "ignore" }).error;
}

const [name, flag] = process.argv.slice(2);
const t = TARGETS[name];
if (!t) die("usage: node scripts/setup-native.mjs whisper|llama [--if-needed|--check]");
if (!MAC && !WIN) die("Gomnote builds on macOS and Windows only.");

const dest = path.join(ROOT, "vendor", t.dir);
const build = path.join(dest, "build");
const binDir = path.join(build, "bin");
const exe = WIN ? `${t.bin}.exe` : t.bin;
const bin = path.join(binDir, exe);
const stamp = path.join(binDir, `${t.bin}.tag`);
const b = backend();
// macOS keeps the bare tag (release.sh and existing builds read it); elsewhere the backend is part of it.
const want = MAC ? t.tag : `${t.tag} ${b} dll`;

const upToDate = () => fs.existsSync(bin) && (fs.existsSync(stamp) ? fs.readFileSync(stamp, "utf8").trim() : "") === want;
if (flag === "--check") process.exit(upToDate() ? 0 : 1);
if (flag === "--if-needed") {
  if (upToDate()) process.exit(0);
  console.log(`Building ${t.bin} ${want} (first run or new version: a few minutes)…`);
}

if (!has("git")) die("git is missing: https://git-scm.com");
if (!has("cmake")) die(MAC ? "CMake is missing: brew install cmake (https://brew.sh)" : "CMake is missing: https://cmake.org/download/");
if (WIN && !process.env.VULKAN_SDK && b === "vulkan")
  die("GOMNOTE_GGML_BACKEND=vulkan needs the Vulkan SDK (https://vulkan.lunarg.com), VULKAN_SDK is not set.");

if (!fs.existsSync(path.join(dest, ".git"))) {
  run("git", ["clone", "--depth", "1", "--branch", t.tag, t.repo, dest]);
} else {
  run("git", ["-C", dest, "fetch", "--depth", "1", "origin", `refs/tags/${t.tag}:refs/tags/${t.tag}`]);
  run("git", ["-C", dest, "checkout", "-q", t.tag]);
}

// From scratch: caches and generated files hold absolute paths (a moved repo fails to build) and old flags.
// The previous binary in bin/ stays until the new one is built: the app may be using it.
fs.mkdirSync(build, { recursive: true });
for (const e of fs.readdirSync(build)) if (e !== "bin") fs.rmSync(path.join(build, e), { recursive: true, force: true });

run("cmake", ["-S", dest, "-B", build, "-DCMAKE_BUILD_TYPE=Release", ...backendFlags(b), ...t.flags]);
run("cmake", ["--build", build, "--config", "Release", "-j", "8", "--target", t.bin]);

// Visual Studio (multi-config) puts it in bin/Release/, with its libraries: bring them to bin/, where the app looks, in place of the old ones.
if (WIN) {
  const built = path.join(binDir, "Release");
  if (fs.existsSync(path.join(built, exe))) {
    try {
      const library = (f) => f.toLowerCase().endsWith(".dll");
      for (const f of fs.readdirSync(binDir).filter(library)) fs.rmSync(path.join(binDir, f));
      for (const f of [exe, ...fs.readdirSync(built).filter(library)]) fs.copyFileSync(path.join(built, f), path.join(binDir, f));
    } catch (e) {
      die(`Cannot replace ${bin} (${e.code}): is ${exe} running? Quit the app and run this again.`);
    }
    fs.rmSync(built, { recursive: true, force: true });
  }
}
if (!fs.existsSync(bin)) die(`Build finished but ${bin} is missing.`);
fs.writeFileSync(stamp, `${want}\n`);
console.log(`OK: ${bin} (${want})`);
