#!/usr/bin/env node
/**
 * The part of a release that is the same on every system: our compiled code, the production packages, the native programs, the
 * data and the license texts, into the `resources` folder of an Electron app:
 *   <resources>/app/        the app, with the same relative paths as the repo: core/config.ts finds everything the same way
 *   <resources>/licenses/   what THIRD_PARTY_NOTICES.md says must ship
 *
 *   node scripts/stage-app.mjs <resources> <native program>…   used by release.sh (macOS); release-windows.mjs imports it
 *
 * Every file that ships is named here, so that nothing private (data/private, keys, models) goes along. dist/ is not
 * touched: a running dev app may be using it. LICENSES.txt must be fresh (npm run licenses).
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const self = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(self), "..");
const require = createRequire(import.meta.url);

function run(cmd, args, opts = {}) {
  // stdout is for the caller's own result (release.sh prints the path of the .dmg).
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: ["inherit", 2, 2], ...opts });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${path.basename(cmd)} ${args.join(" ")} failed (${r.status ?? r.signal})`);
}

/** npm is a .cmd on Windows, which cannot be started directly: use npm's own script when npm started us. */
function npm(args, cwd) {
  const cli = process.env.npm_execpath;
  if (cli?.endsWith(".js")) run(process.execPath, [cli, ...args], { cwd });
  else run("npm", args, { cwd, shell: process.platform === "win32" });
}

function copy(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true, preserveTimestamps: true });
}

/** ONNX Runtime comes for every system; on Windows also with what only its GPU mode loads (we run it on the CPU). */
function pruneOnnxRuntime(app, platform) {
  const bin = path.join(app, "node_modules", "onnxruntime-node", "bin");
  const arch = platform === "win32" ? "x64" : "arm64";
  for (const napi of fs.readdirSync(bin)) {
    const dir = path.join(bin, napi);
    for (const os of fs.readdirSync(dir)) {
      if (os !== platform) fs.rmSync(path.join(dir, os), { recursive: true });
      else for (const a of fs.readdirSync(path.join(dir, os))) if (a !== arch) fs.rmSync(path.join(dir, os, a), { recursive: true });
    }
    for (const gpu of ["DirectML.dll", "dxcompiler.dll", "dxil.dll"]) fs.rmSync(path.join(dir, platform, arch, gpu), { force: true });
  }
}

/** Images the app opens itself. Windows: icon.ico for the window and taskbar, icon.png for the tray (main/tray-icon.ts). */
export const appAssets = (platform) => (platform === "win32" ? ["icon.ico", "icon.png"] : ["trayTemplate.png", "trayTemplate@2x.png"]);

/** `natives`: programs and libraries we build, relative to the repo (they keep that path). */
export function stageApp(resources, { platform = process.platform, natives }) {
  const app = path.join(resources, "app");
  const say = (what) => console.error(`── ${what}`);
  fs.mkdirSync(app, { recursive: true });

  say("compiling");
  const tsc = path.join(path.dirname(require.resolve("typescript/package.json")), "bin", "tsc");
  run(process.execPath, [tsc, "-p", "tsconfig.json", "--outDir", path.join(app, "dist"), "--sourceMap", "false"]);
  run(process.execPath, [tsc, "-p", "tsconfig.renderer.json", "--outDir", path.join(app, "dist", "electron"), "--sourceMap", "false"]);
  const renderer = path.join("src", "electron", "renderer");
  for (const f of fs.readdirSync(path.join(ROOT, renderer)))
    if (/\.(html|css)$/.test(f)) copy(path.join(ROOT, renderer, f), path.join(app, "dist", "electron", "renderer", f));

  say("production packages");
  for (const f of ["package.json", "package-lock.json"]) copy(path.join(ROOT, f), path.join(app, f));
  npm(["ci", "--omit=dev", "--ignore-scripts", "--prefer-offline", "--no-audit", "--no-fund"], app);
  fs.rmSync(path.join(app, "package-lock.json"));
  pruneOnnxRuntime(app, platform);
  const pkg = JSON.parse(fs.readFileSync(path.join(app, "package.json"), "utf8"));
  const keep = ["name", "version", "description", "license", "author", "homepage", "type", "main"];
  fs.writeFileSync(path.join(app, "package.json"), `${JSON.stringify(Object.fromEntries(keep.map((k) => [k, pkg[k]])), null, 2)}\n`);

  // Named one by one: data/private never ships.
  const assets = appAssets(platform).map((f) => path.join("assets", f));
  for (const f of [...natives, path.join("data", "glossary.starter.json"), path.join("data", "lexicon"), ...assets])
    copy(path.join(ROOT, f), path.join(app, f));

  const legal = path.join(resources, "licenses");
  const vendor = path.join(ROOT, "vendor");
  const electron = path.join(path.dirname(require.resolve("electron/package.json")), "dist");
  for (const f of ["LICENSE", "LICENSES.txt", "THIRD_PARTY_NOTICES.md", "third_party"]) copy(path.join(ROOT, f), path.join(legal, f));
  copy(path.join(electron, "LICENSE"), path.join(legal, "LICENSE.electron.txt"));
  copy(path.join(electron, "LICENSES.chromium.html"), path.join(legal, "LICENSES.chromium.html"));
  for (const repo of ["whisper.cpp", "llama.cpp"]) copy(path.join(vendor, repo, "LICENSE"), path.join(legal, `LICENSE.${repo}.txt`));
  copy(path.join(vendor, "llama.cpp", "licenses"), legal);
  // Code llama.cpp embeds (cpp-httplib, hash functions…): LICENSE.<folder>.txt
  const embedded = path.join(vendor, "llama.cpp", "vendor");
  for (const f of fs.readdirSync(embedded, { recursive: true }))
    if (path.basename(f).startsWith("LICENSE") && fs.statSync(path.join(embedded, f)).isFile())
      copy(path.join(embedded, f), path.join(legal, `LICENSE.${path.basename(path.dirname(f))}.txt`));
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === self) {
  const [resources, ...natives] = process.argv.slice(2);
  if (!resources || !natives.length) {
    console.error("usage: node scripts/stage-app.mjs <resources folder> <native program>…");
    process.exit(2);
  }
  stageApp(path.resolve(resources), { natives });
}
