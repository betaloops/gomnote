/**
 * Build what people install on Windows: release/<Name>-<version>-x64-setup.exe. Run on Windows x64, by `npm run release`.
 *
 *   npm run release                    signed (needs a code signing certificate, docs/design/release.md)
 *   npm run release -- --unsigned      not signed: Windows warns about it before it runs
 *
 * <PREFIX>_SIGN_IDENTITY = SHA-1 thumbprint of the certificate, in the user's certificate store.
 *
 * The steps are exported one by one, so that all but the native programs can be tried on macOS too.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { windowsBundle } from "./make-bundle-windows.mjs";
import { setFuses } from "./fuses.mjs";
import { readPe } from "./pe.mjs";
import { stageApp } from "./stage-app.mjs";
import { visualStudio } from "./windows-tools.mjs";

const self = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(self), "..");
const TIMESTAMP_URL = "http://timestamp.digicert.com";
/** Folders of the servers, relative to the repo: the .exe with ggml's libraries beside it. */
const SERVERS = [
  { target: "whisper", dir: path.join("vendor", "whisper.cpp", "build", "bin"), exe: "whisper-server.exe" },
  { target: "llama", dir: path.join("vendor", "llama.cpp", "build", "bin"), exe: "llama-server.exe" },
];
const HELPERS = ["mic-watch", "audio-convert"];

const say = (what) => console.error(`── ${what}`);
class ReleaseError extends Error {}
const die = (msg) => {
  throw new ReleaseError(msg);
};

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: ["inherit", 2, 2], ...opts });
  if (r.error) die(`${cmd}: ${r.error.message}`);
  if (r.status !== 0) die(`${path.basename(cmd)} failed (${r.status ?? r.signal})`);
}
const passes = (script, ...args) => spawnSync(process.execPath, [path.join(ROOT, script), ...args], { stdio: "ignore" }).status === 0;
const filesIn = (dir) =>
  fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name));
const isProgram = (f) => /\.(exe|dll|node)$/i.test(f);

/** Newest folder matching a version number, e.g. …\MSVC\14.44.35112. */
function newest(dir) {
  if (!fs.existsSync(dir)) return null;
  const v = (n) => n.split(".").map(Number);
  const all = fs.readdirSync(dir).filter((n) => /^\d+(\.\d+)+$/.test(n));
  all.sort((a, b) => v(b).reduce((r, x, i) => r || x - (v(a)[i] ?? 0), 0));
  return all[0] ? path.join(dir, all[0]) : null;
}

/**
 * The Visual C++ runtime (msvcp140.dll…): ONNX Runtime and the servers need it, and a PC without other programs built with
 * Visual C++ does not have it. Microsoft lets it be shipped beside the program, taken from Visual Studio's Redist folder.
 */
function vcRuntime() {
  const vs = visualStudio();
  const redist = vs && newest(path.join(vs, "VC", "Redist", "MSVC"));
  const x64 = redist && path.join(redist, "x64");
  const crt = x64 && fs.existsSync(x64) && fs.readdirSync(x64).find((n) => /^Microsoft\.VC\d+\.CRT$/.test(n));
  if (!crt)
    die("the Visual C++ runtime to ship is not in Visual Studio's folder: add “C++ Redistributable Update” in the Visual Studio Installer");
  const dir = path.join(x64, crt);
  return fs.readdirSync(dir).map((f) => path.join(dir, f));
}

function findMakensis() {
  const own = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles]
    .filter(Boolean)
    .map((p) => path.join(p, "NSIS", "makensis.exe"))
    .find((f) => fs.existsSync(f));
  if (own) return own;
  if (!spawnSync("makensis", ["-VERSION"], { stdio: "ignore" }).error) return "makensis";
  return die("NSIS, which makes the installer, is missing: winget install NSIS.NSIS");
}

function findSigntool() {
  const sdk = newest(path.join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Windows Kits", "10", "bin"));
  const f = sdk && path.join(sdk, "x64", "signtool.exe");
  return f && fs.existsSync(f) ? f : die("signtool.exe is missing: add the Windows SDK in the Visual Studio Installer");
}

/** The program folder, as it will be on the user's PC. `crt`: files of the Visual C++ runtime. */
export async function stageWindows(dir, { electron, natives, crt }) {
  const work = path.dirname(dir);
  // Hard links to node_modules: copied, or signing them would change Electron's files there too.
  const exe = await windowsBundle(electron, { outDir: path.join(work, "bundle"), registerId: () => {} });
  const linked = path.dirname(exe);
  fs.cpSync(linked, dir, { recursive: true });
  await setFuses(path.join(dir, path.basename(exe))); // before signing
  fs.rmSync(path.join(dir, "resources", "default_app.asar"), { force: true });
  stageApp(path.join(dir, "resources"), { platform: "win32", natives });
  // Windows looks beside the .exe that starts: the app itself (ONNX Runtime runs in it) and each server.
  for (const to of [dir, ...SERVERS.map((s) => path.join(dir, "resources", "app", s.dir))])
    for (const f of crt) fs.copyFileSync(f, path.join(to, path.basename(f)));
}

/** Parts of Windows itself; vulkan-1.dll comes with the graphics driver: only ggml's Vulkan part may need it (no driver = CPU). */
const RUNTIME = /^(msvcp|vcruntime|vccorlib|concrt|vcomp|ucrtbased|libomp|vulkan-1)/i;

/** A program that starts here may not start on the user's PC: every library it needs must ship with it or be part of Windows. */
export function checkLibraries(dir, system32 = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32")) {
  const problems = [];
  const names = (d) => new Set(fs.readdirSync(d).map((f) => f.toLowerCase()));
  const root = names(dir);
  for (const f of filesIn(dir).filter(isProgram)) {
    const pe = readPe(f);
    if (!pe) {
      problems.push(`${path.relative(dir, f)} is not a 64-bit Windows program`);
      continue;
    }
    const beside = names(path.dirname(f));
    for (const lib of pe.imports) {
      const l = lib.toLowerCase();
      if (beside.has(l) || l.startsWith("api-ms-win-") || l.startsWith("ext-ms-")) continue;
      // A library loaded by the app itself also finds what is beside the app.
      if (root.has(l) && !/\.exe$/i.test(f)) continue;
      if (l === "vulkan-1.dll" && /^(ggml-vulkan|vk_swiftshader)/i.test(path.basename(f))) continue;
      if (!RUNTIME.test(l) && (!fs.existsSync(system32) || fs.existsSync(path.join(system32, l)))) continue;
      problems.push(`${path.relative(dir, f)} needs ${lib}, which users may not have`);
    }
  }
  return problems;
}

/** Longest path under the program folder: Windows stops at 260 characters, and the user's folder comes in front. */
export function longestPath(dir) {
  return Math.max(...filesIn(dir).map((f) => path.relative(dir, f).length));
}

/** Setup .exe from the program folder (scripts/installer.nsi). `sign`: command line that signs the file appended to it, or null. */
export function makeInstaller({ makensis, dir, out, app, version, publisher, sign }) {
  const define = {
    NAME: app.name,
    DATA_DIR: app.id,
    APP_ID: app.installedId,
    URL: `https://${app.domain}`,
    VERSION: version,
    VERSION4: `${version.split(/[-+]/)[0]}.0`,
    PUBLISHER: publisher,
    SIZE_KB: Math.ceil(filesIn(dir).reduce((n, f) => n + fs.statSync(f).size, 0) / 1024),
    SRC: dir,
    OUT: out,
    ICON: path.join(ROOT, "assets", "icon.ico"),
    ...(sign ? { SIGN: sign } : {}),
  };
  const args = Object.entries(define).map(([k, v]) => `-D${k}=${v}`);
  run(makensis, ["-V2", "-INPUTCHARSET", "UTF8", ...args, path.join(ROOT, "scripts", "installer.nsi")]);
}

async function main(argv) {
  const unknown = argv.find((a) => a !== "--unsigned");
  if (unknown) die(`unknown option: ${unknown} (only --unsigned)`);
  const unsigned = argv.includes("--unsigned");
  if (process.platform !== "win32" || process.arch !== "x64") die("run this on Windows x64");

  // ───────────── checks first: nothing slow runs before they pass ─────────────

  const { APP, INSTALLED_APP_ID } = await import(pathToFileURL(path.join(ROOT, "dist/core/app.js")).href).catch(() =>
    die("run npm run app once first (dist/ is missing)"),
  );
  if (!INSTALLED_APP_ID) die("dist/ is old: npm run build:app");
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const identity = process.env[`${APP.envPrefix}_SIGN_IDENTITY`]?.replace(/\s/g, "");
  if (!unsigned && !/^[0-9a-f]{40}$/i.test(identity ?? ""))
    die(
      `set ${APP.envPrefix}_SIGN_IDENTITY to the thumbprint of the code signing certificate (docs/design/release.md), or run npm run release -- --unsigned`,
    );
  const signtool = unsigned ? null : findSigntool();
  const makensis = findMakensis();
  for (const s of SERVERS) {
    if (!passes("scripts/setup-native.mjs", s.target, "--check"))
      die(`${s.exe} is missing or not built from the pinned version: npm run setup:${s.target}`);
    if (!fs.existsSync(path.join(ROOT, s.dir, "ggml-vulkan.dll")))
      die(
        `${s.exe} is built without Vulkan: it would never use the user's GPU. Install the Vulkan SDK (npm run app offers it), then npm run setup:${s.target}`,
      );
  }
  for (const h of HELPERS)
    if (!passes(`tools/${h}/build-windows.mjs`, "--check")) die(`${h}.exe is missing or old: node tools/${h}/build-windows.mjs`);
  const crt = vcRuntime();

  say(`${APP.name} ${pkg.version}, ${unsigned ? "not signed" : `certificate ${identity}`}`);
  run(process.execPath, [path.join(ROOT, "scripts", "licenses.mjs")]); // also writes LICENSES.txt, which ships

  const release = path.join(ROOT, "release");
  fs.mkdirSync(release, { recursive: true });
  const work = fs.mkdtempSync(path.join(release, ".work."));
  try {
    const dir = path.join(work, APP.name);
    const natives = [
      ...SERVERS.flatMap((s) =>
        [s.exe, ...fs.readdirSync(path.join(ROOT, s.dir)).filter((f) => /\.dll$/i.test(f))].map((f) => path.join(s.dir, f)),
      ),
      ...HELPERS.map((h) => path.join("vendor", `${h}.exe`)),
    ];
    const { default: electron } = await import("electron");
    await stageWindows(dir, { electron, natives, crt });
    const problems = checkLibraries(dir);
    if (problems.length) die(`these would not start on another PC:\n  ${problems.join("\n  ")}`);

    let sign = null;
    if (signtool) {
      const args = ["sign", "/q", "/sha1", identity, "/fd", "sha256", "/tr", TIMESTAMP_URL, "/td", "sha256"];
      sign = `"${signtool}" ${args.join(" ")}`;
      say("signing");
      const mine = filesIn(dir).filter((f) => isProgram(f) && !readPe(f)?.signed); // Microsoft's own files stay as they are
      for (let i = 0; i < mine.length; i += 20) run(signtool, [...args, ...mine.slice(i, i + 20)]);
    }

    say("installer (a few minutes: it compresses everything)");
    const name = `${APP.name}-${pkg.version}-x64-setup${unsigned ? "-unsigned" : ""}.exe`;
    const made = path.join(work, name);
    const app = { ...APP, installedId: INSTALLED_APP_ID };
    makeInstaller({ makensis, dir, out: made, app, version: pkg.version, publisher: pkg.author.replace(/\s*<.*/, ""), sign });
    if (signtool) {
      run(signtool, ["sign", "/q", "/sha1", identity, "/fd", "sha256", "/tr", TIMESTAMP_URL, "/td", "sha256", made]);
      run(signtool, ["verify", "/pa", "/q", made]);
    }
    const out = path.join(release, name);
    fs.rmSync(out, { force: true });
    fs.renameSync(made, out);
    say(`done: ${Math.round(fs.statSync(out).size / 1e6)} MB, longest path ${longestPath(dir)} characters`);
    if (unsigned) console.error("Not signed: Windows shows “Windows protected your PC” until the user picks More info → Run anyway.");
    else {
      say(`once the setup can be downloaded, in RELEASES, src/release.ts of ${APP.id}-cloud:`);
      console.error(`  "win32-x64": { version: "${pkg.version}", notes: "" },`);
    }
    console.log(out);
  } finally {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === self) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e instanceof ReleaseError ? `release: ${e.message}` : e);
    process.exit(1);
  });
}
