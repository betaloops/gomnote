/**
 * Windows build tools for `npm run app` (scripts/bootstrap.mjs): finds git, CMake, the Visual Studio C++ build
 * tools and the Vulkan SDK, and offers to install what is missing with winget (built into Windows 10 1809+ / 11).
 * Node.js itself cannot be installed from here: this script runs on it.
 *
 * Asks before installing anything (installers change the system and show a UAC prompt). Without a terminal to
 * ask in (CI), it installs only with GOMNOTE_INSTALL_TOOLS=1, otherwise prints the commands and stops.
 * Installers change PATH and VULKAN_SDK in the registry, which this process does not see: they are read back
 * from there, so the build can go on without opening a new terminal.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";

const VS_OVERRIDE = "--passive --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended";

/** What the build needs; `optional` = the build works without it (CPU instead of GPU). */
const TOOLS = [
  { name: "git", id: "Git.Git", found: () => runs("git") },
  { name: "CMake", id: "Kitware.CMake", found: () => runs("cmake") },
  {
    name: "Visual Studio Build Tools (C++)",
    id: "Microsoft.VisualStudio.BuildTools",
    override: VS_OVERRIDE,
    note: "about 5 GB, 10–20 minutes",
    found: () => !!visualStudio(),
  },
  {
    name: "Vulkan SDK",
    id: "KhronosGroup.VulkanSDK",
    optional: true,
    note: "whisper and the local LLM on the GPU; without it they run on the CPU",
    found: () => !!process.env.VULKAN_SDK,
  },
];

function runs(cmd) {
  const r = spawnSync(cmd, ["--version"], { stdio: "ignore" });
  return !r.error && r.status === 0;
}

/** Folder of the Visual Studio (or Build Tools) with the x64 C++ compiler, or null. vswhere ships with every Visual Studio installer. */
export function visualStudio() {
  const vswhere = path.join(
    process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)",
    "Microsoft Visual Studio",
    "Installer",
    "vswhere.exe",
  );
  if (!fs.existsSync(vswhere)) return null;
  const r = spawnSync(
    vswhere,
    ["-latest", "-products", "*", "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"],
    { encoding: "utf8" },
  );
  return (r.status === 0 && r.stdout.trim().split(/\r?\n/)[0]) || null;
}

/** A Vulkan driver is present (the GPU driver installs vulkan-1.dll). Without it the Vulkan part is not used: no point in its SDK. */
function hasVulkanDriver() {
  return fs.existsSync(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "vulkan-1.dll"));
}

/** Values of one registry Environment key, %VAR% expanded. */
function regEnv(key) {
  const r = spawnSync("reg", ["query", key], { encoding: "utf8" });
  const out = {};
  if (r.status !== 0) return out;
  for (const line of r.stdout.split(/\r?\n/)) {
    const m = /^\s+(\S+)\s+REG_(?:EXPAND_)?SZ\s+(.*)$/.exec(line);
    if (m) out[m[1].toUpperCase()] = m[2].replace(/%([^%]+)%/g, (all, v) => process.env[v] ?? all);
  }
  return out;
}

/** PATH and VULKAN_SDK as a new terminal would see them (machine + user), into this process and its children. */
function refreshEnv() {
  const machine = regEnv("HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment");
  const user = regEnv("HKCU\\Environment");
  const paths = [machine.PATH, user.PATH, process.env.PATH].filter(Boolean).join(";").split(";");
  process.env.PATH = [...new Set(paths.filter(Boolean))].join(";");
  const sdk = user.VULKAN_SDK ?? machine.VULKAN_SDK;
  if (sdk) process.env.VULKAN_SDK = sdk;
}

function wingetArgs(t) {
  const args = ["install", "--exact", "--id", t.id, "--accept-package-agreements", "--accept-source-agreements"];
  return t.override ? [...args, "--override", t.override] : args;
}

const quote = (a) => (/\s/.test(a) ? `"${a}"` : a);

async function ask(rl, question) {
  if (!rl) return process.env.GOMNOTE_INSTALL_TOOLS === "1";
  const a = (await rl.question(`${question} [Y/n] `)).trim().toLowerCase();
  return a === "" || a === "y" || a === "yes" || a === "c" || a === "co" || a === "có";
}

/** Make sure the build tools are there; returns false (after saying why) when the build cannot go on. */
export async function ensureWindowsTools() {
  refreshEnv(); // installed earlier, in a terminal opened before that
  const missing = TOOLS.filter((t) => !t.found() && !(t.optional && !hasVulkanDriver()));
  if (!missing.length) return true;

  const required = missing.filter((t) => !t.optional);
  const optional = missing.filter((t) => t.optional);
  const winget = runs("winget");
  const interactive = process.stdin.isTTY && process.stdout.isTTY;
  console.log("Missing for the build:");
  for (const t of missing) console.log(`  - ${t.name}${t.optional ? " (optional)" : ""}${t.note ? `: ${t.note}` : ""}`);

  const manual = () => {
    console.error("\nInstall them, then open a new terminal and run npm run app again:");
    for (const t of missing) console.error(`  winget ${wingetArgs(t).map(quote).join(" ")}`);
  };
  if (!winget) {
    console.error("\nwinget is not available (Microsoft Store → App Installer).");
    manual();
    return required.length === 0;
  }
  if (!interactive && process.env.GOMNOTE_INSTALL_TOOLS !== "1") {
    manual();
    console.error("(or set GOMNOTE_INSTALL_TOOLS=1 to install them now)");
    return required.length === 0;
  }

  const rl = interactive ? readline.createInterface({ input: process.stdin, output: process.stdout }) : null;
  try {
    const chosen = [];
    if (
      required.length &&
      (await ask(rl, `\nInstall ${required.map((t) => t.name).join(", ")} with winget? Windows may ask for permission.`))
    )
      chosen.push(...required);
    for (const t of optional) if (await ask(rl, `Install ${t.name} (${t.note})?`)) chosen.push(t);
    for (const t of chosen) {
      console.log(`\nInstalling ${t.name}…`);
      // Exit codes vary (e.g. "already installed"): what counts is whether the tool is found afterwards.
      spawnSync("winget", wingetArgs(t), { stdio: "inherit" });
    }
  } finally {
    rl?.close();
  }

  refreshEnv();
  const still = required.filter((t) => !t.found());
  if (still.length) {
    console.error(`\nStill missing: ${still.map((t) => t.name).join(", ")}.`);
    console.error("If it was just installed, open a new terminal and run npm run app again.");
    return false;
  }
  return true;
}
