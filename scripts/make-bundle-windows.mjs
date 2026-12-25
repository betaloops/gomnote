/**
 * Windows counterpart of make-bundle.sh: vendor/<Name>/<Name>.exe, node_modules' Electron with our name, icon and version
 * written into the executable. Without it the taskbar, Task Manager, the volume mixer, the microphone list in Privacy settings
 * and "About" show "Electron" and its icon. Name and ids come from dist/core/app.js: nothing hardcoded here.
 *
 * The other files are hard links to node_modules (a copy where that fails), so it costs no disk space. Rebuilt only when its
 * inputs change. The executable is edited with resedit (MIT, plain JavaScript; dev only).
 *
 * Also registers the app's id for the current user (HKCU): Windows shows notifications of a program that is not installed
 * only when its id is known, and takes the name and icon on them from there.
 */
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Data, NtExecutable, NtExecutableResource, Resource } from "resedit";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** English (US), Unicode: the language of Electron's own version text. */
const LANG = { lang: 1033, codepage: 1200 };

/** `exe` (bytes of electron.exe) with our icon and version text. */
export function brandExe(exe, { name, version, company, fileName, ico }) {
  const pe = NtExecutable.from(exe, { ignoreCert: true });
  const res = NtExecutableResource.from(pe);
  const icons = Data.IconFile.from(ico).icons.map((i) => i.data);
  // The first group is the one Explorer and the taskbar take.
  const group = Resource.IconGroupEntry.fromEntries(res.entries)[0];
  Resource.IconGroupEntry.replaceIconsForResource(res.entries, group?.id ?? 1, group?.lang ?? LANG.lang, icons);

  const info = Resource.VersionInfo.fromEntries(res.entries)[0] ?? Resource.VersionInfo.createEmpty();
  const [major = 0, minor = 0, patch = 0] = version.split(/[.-]/).map(Number);
  info.setFileVersion(major, minor, patch, 0, LANG.lang);
  info.setProductVersion(major, minor, patch, 0, LANG.lang);
  info.setStringValues(LANG, {
    FileDescription: name, // what Task Manager and the volume mixer show
    ProductName: name,
    InternalName: name,
    OriginalFilename: fileName,
    CompanyName: company,
    LegalCopyright: `© ${company}`,
    FileVersion: version,
    ProductVersion: version,
  });
  info.outputToResourceEntries(res.entries);
  res.outputResource(pe);
  return Buffer.from(pe.generate());
}

/** The PNG inside an .ico (its 256 px image). */
export function pngOf(ico) {
  for (let i = 0; i < ico.readUInt16LE(4); i++) {
    const at = ico.readUInt32LE(6 + 16 * i + 12);
    const bytes = ico.subarray(at, at + ico.readUInt32LE(6 + 16 * i + 8));
    if (bytes.readUInt32BE(0) === 0x89504e47) return bytes;
  }
  return null;
}

function linkTree(from, to, skip) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name);
    const b = path.join(to, e.name);
    if (skip(a)) continue;
    if (e.isDirectory()) linkTree(a, b, skip);
    else {
      try {
        fs.linkSync(a, b);
      } catch {
        fs.copyFileSync(a, b);
      }
    }
  }
}

/** The antivirus reads a new executable at once, and Windows does not move a folder with an open file: wait for it. */
async function moveDir(from, to) {
  for (let i = 1; ; i++) {
    try {
      return fs.renameSync(from, to);
    } catch (e) {
      if (process.platform !== "win32" || i > 20) throw e;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

function register(id, name, icon) {
  const key = `HKCU\\Software\\Classes\\AppUserModelId\\${id}`;
  for (const [value, data] of [
    ["DisplayName", name],
    ["IconUri", icon],
  ]) {
    const r = spawnSync("reg", ["add", key, "/v", value, "/t", "REG_SZ", "/d", data, "/f"], { stdio: "ignore", windowsHide: true });
    if (r.error || r.status !== 0) console.warn(`Could not register ${id}: notifications may not show.`);
  }
}

/**
 * Path of the executable to run, built if needed. `electron`: path of electron.exe. `outDir` and `registerId` are for tests
 * (this also builds on macOS, from Electron's Windows files).
 */
export async function windowsBundle(electron, { outDir = path.join(ROOT, "vendor"), registerId = register } = {}) {
  const { APP, APP_USER_MODEL_ID } = await import(pathToFileURL(path.join(ROOT, "dist/core/app.js")).href);
  const pkg = createRequire(import.meta.url)("../package.json");
  const icoFile = path.join(ROOT, "assets", "icon.ico");
  const ico = fs.readFileSync(icoFile);
  const dir = path.join(outDir, APP.name);
  const fileName = `${APP.name}.exe`;
  const stampFile = path.join(outDir, `.${APP.id}-bundle.stamp`);

  const dist = path.dirname(electron);
  const hash = crypto
    .createHash("sha256")
    .update(ico)
    .update(fs.readFileSync(fileURLToPath(import.meta.url)));
  const stamp = [
    fs.readFileSync(path.join(dist, "version"), "utf8").trim(),
    fs.statSync(electron).size,
    APP.name,
    APP_USER_MODEL_ID,
    pkg.version,
    dir, // registered with its full path
    hash.digest("hex"),
  ].join("\n");
  const exe = path.join(dir, fileName);
  if (fs.existsSync(exe) && fs.existsSync(stampFile) && fs.readFileSync(stampFile, "utf8") === stamp) return exe;

  console.log(`Building ${path.relative(ROOT, exe)}…`);
  fs.mkdirSync(outDir, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(outDir, ".bundle."));
  try {
    linkTree(dist, tmp, (f) => f === electron);
    const branded = brandExe(fs.readFileSync(electron), {
      name: APP.name,
      version: pkg.version,
      company: pkg.author.replace(/\s*<.*/, ""),
      fileName,
      ico,
    });
    fs.writeFileSync(path.join(tmp, fileName), branded);
    const png = pngOf(ico);
    if (png) fs.writeFileSync(path.join(tmp, "icon.png"), png);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await moveDir(tmp, dir);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  registerId(APP_USER_MODEL_ID, APP.name, path.join(dir, "icon.png"));
  fs.writeFileSync(stampFile, stamp);
  return exe;
}
