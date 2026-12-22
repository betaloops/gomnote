#!/usr/bin/env node
/**
 * `npm run licenses`: the license gate, and LICENSES.txt for the app's notices.
 *
 * 1. Production packages (transitive, from package-lock.json): the package.json "license" field must be
 *    an SPDX expression of whitelisted licenses (ALLOWED; `A OR B` needs one of them, `A AND B` both).
 * 2. Every installed package, dev and nested ones included: the ACTUAL license files are read, not just
 *    the field. Why: "MIT + Commons Clause" (forbids selling a product whose value comes mainly from the
 *    software) ships in real npm packages whose repo and package.json still say "MIT". Restrictive terms
 *    fail; a production package with no license file fails until its upstream text is read
 *    (scripts/license-review.json).
 * 3. LICENSES.txt: each production package with its license, repository and full license text.
 *
 * No third-party tool: license-checker, the usual one for 1 and 3, is unmaintained and pulls
 * in a vulnerable glob.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spdxAllowed } from "./spdx.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RESTRICTIVE = [
  [/commons\s+clause/i, "Commons Clause"],
  [/business\s+source\s+license/i, "BUSL"],
  [/server\s+side\s+public\s+license/i, "SSPL"],
  [/elastic\s+license/i, "Elastic License"],
  [/polyform/i, "PolyForm"],
  [/non[-\s]?commercial/i, "non-commercial"],
  [/GNU\s+(affero\s+|lesser\s+)?general\s+public\s+license/i, "GPL family"],
  [/\bsell\b[^.]{0,80}\bprohibit|\bmay\s+not\s+sell\b/i, "sale restriction"],
];
const LICENSE_FILE = /^(licen[cs]e|copying|notice)(\.|-|$)/i;

/** Production dependency names (transitive), from package-lock.json. */
function productionPackages() {
  const lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));
  const prod = new Set();
  for (const [p, info] of Object.entries(lock.packages ?? {})) {
    if (p && !info.dev && !info.devOptional) prod.add(p);
  }
  return prod;
}

function* packageDirs(dir, rel = "node_modules") {
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    if (name.startsWith(".")) continue;
    const d = path.join(dir, name);
    const r = `${rel}/${name}`;
    if (name.startsWith("@")) {
      yield* packageDirs(d, r);
      continue;
    }
    if (!fs.existsSync(path.join(d, "package.json"))) continue;
    yield { dir: d, rel: r };
    yield* packageDirs(path.join(d, "node_modules"), `${r}/node_modules`);
  }
}

const review = JSON.parse(fs.readFileSync(path.join(root, "scripts/license-review.json"), "utf8"));
const prod = productionPackages();
const problems = [];
const reviewed = [];
const missing = [];
const missingNotices = [];
let scanned = 0;

for (const { dir, rel } of packageDirs(path.join(root, "node_modules"))) {
  scanned++;
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  const files = fs.readdirSync(dir).filter((f) => LICENSE_FILE.test(f) && fs.statSync(path.join(dir, f)).isFile());
  // package.json may also carry a free-text license ("SEE LICENSE IN …", or the clause itself).
  const texts = files.map((f) => [f, fs.readFileSync(path.join(dir, f), "utf8")]);
  texts.push(["package.json#license", JSON.stringify(pkg.license ?? pkg.licenses ?? "")]);
  for (const [f, text] of texts) {
    for (const [re, label] of RESTRICTIVE) {
      if (!re.test(text)) continue;
      const key = `${pkg.name}@${pkg.version} ${f}: ${label}`;
      if (review.flags?.[key]) reviewed.push(key);
      else problems.push(`${rel}: ${key}`);
    }
  }
  if (!files.length) {
    const key = `${pkg.name}@${pkg.version}`;
    if (review.noFile?.[key]) reviewed.push(`${key} (no license file; upstream text reviewed)`);
    else missing.push({ rel, key, prod: prod.has(rel), license: pkg.license });
  }
}

// npm packages that bundle native code without shipping its notices: the texts live in
// third_party/<prefix>-<version>/ (see third_party/README.md), checked like any license text.
const VENDORED_NOTICES = { "onnxruntime-node": { prefix: "onnxruntime", files: ["LICENSE", "ThirdPartyNotices.txt"] } };
for (const [name, { prefix, files }] of Object.entries(VENDORED_NOTICES)) {
  const pj = path.join(root, "node_modules", name, "package.json");
  if (!fs.existsSync(pj)) continue;
  const { version } = JSON.parse(fs.readFileSync(pj, "utf8"));
  const dir = `third_party/${prefix}-${version}`;
  for (const f of files) {
    const p = path.join(root, dir, f);
    if (!fs.existsSync(p)) {
      missingNotices.push(`${name}@${version}: ${dir}/${f} — add the upstream notices for this version (third_party/README.md)`);
      continue;
    }
    for (const [re, label] of RESTRICTIVE) {
      if (!re.test(fs.readFileSync(p, "utf8"))) continue;
      const key = `${dir}/${f}: ${label}`;
      if (review.flags?.[key]) reviewed.push(key);
      else problems.push(key);
    }
  }
}

// Native component built from source.
const whisperLicense = path.join(root, "vendor/whisper.cpp/LICENSE");
if (fs.existsSync(whisperLicense)) {
  const t = fs.readFileSync(whisperLicense, "utf8");
  for (const [re, label] of RESTRICTIVE) if (re.test(t)) problems.push(`vendor/whisper.cpp LICENSE: ${label}`);
}

// ── 1 and 3: the license field of production packages, and LICENSES.txt ──

/** The license field as one expression (old packages: {type}, or a `licenses` array meaning any of them). */
function licenseOf(pkg) {
  const one = (l) => (typeof l === "string" ? l : l?.type);
  if (pkg.license) return one(pkg.license) ?? "";
  if (Array.isArray(pkg.licenses)) return pkg.licenses.map(one).filter(Boolean).join(" OR ");
  return "";
}

function repositoryOf(pkg) {
  const r = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url;
  if (!r) return "";
  if (/^[\w.-]+\/[\w.-]+$/.test(r)) return `https://github.com/${r}`;
  const short = /^(github|gitlab|bitbucket):([\w.-]+\/[\w.-]+)$/.exec(r);
  if (short) return `https://${short[1] === "bitbucket" ? "bitbucket.org" : `${short[1]}.com`}/${short[2]}`;
  return r
    .replace(/^git\+/, "")
    .replace(/^git:\/\//, "https://")
    .replace(/^ssh:\/\/git@/, "https://")
    .replace(/\.git$/, "");
}

const notAllowed = [];
const notices = [];
for (const rel of [...prod].sort()) {
  const dir = path.join(root, rel);
  if (!fs.existsSync(path.join(dir, "package.json"))) continue; // optional package for another platform
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  if (pkg.private) continue;
  const license = licenseOf(pkg);
  let ok = false;
  try {
    ok = !!license && spdxAllowed(license);
  } catch {
    ok = false;
  }
  if (!ok) notAllowed.push(`${pkg.name}@${pkg.version} (${rel}): license ${JSON.stringify(license)} not in the whitelist`);
  const files = fs.readdirSync(dir).filter((f) => LICENSE_FILE.test(f) && fs.statSync(path.join(dir, f)).isFile());
  notices.push(
    [
      `${pkg.name}@${pkg.version}`,
      `License: ${license || "(none)"}`,
      ...(repositoryOf(pkg) ? [`Repository: ${repositoryOf(pkg)}`] : []),
      `Path: ${rel}`,
      "",
      ...files.map((f) => `── ${f} ──\n${fs.readFileSync(path.join(dir, f), "utf8").trim()}\n`),
      ...(files.length ? [] : [`(no license file in the package; ${review.noFile?.[`${pkg.name}@${pkg.version}`] ?? "see upstream"})`, ""]),
    ].join("\n"),
  );
}
fs.writeFileSync(
  path.join(root, "LICENSES.txt"),
  `Licenses of the npm packages shipped with the app (production dependencies, transitive).\n` +
    `Generated by \`npm run licenses\` (scripts/licenses.mjs). Native components and models: THIRD_PARTY_NOTICES.md.\n\n` +
    notices.join(`\n${"=".repeat(80)}\n\n`),
);
console.log(`license field: ${notices.length} production packages, ${notAllowed.length} outside the whitelist; LICENSES.txt written`);
for (const p of notAllowed) console.error(`  NOT ALLOWED: ${p}`);

const prodMissing = missing.filter((m) => m.prod);
console.log(
  `license texts: ${scanned} packages scanned; ${reviewed.length} hand-reviewed (scripts/license-review.json); ` +
    `${problems.length} restrictive; ${missing.length} without a license file (${prodMissing.length} production)`,
);
for (const m of missing) {
  const msg = `  no license file: ${m.key} (${m.prod ? "PRODUCTION — read the upstream license, then add to license-review.json" : "dev"}, package.json says ${JSON.stringify(m.license)})`;
  (m.prod ? console.error : console.log)(msg);
}
for (const p of problems) console.error(`  RESTRICTIVE: ${p}`);
for (const p of missingNotices) console.error(`  MISSING NOTICES: ${p}`);
if (problems.length || prodMissing.length || missingNotices.length || notAllowed.length) process.exit(1);
