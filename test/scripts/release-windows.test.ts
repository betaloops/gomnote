/** What the Windows release checks before it hands anything out, on ONNX Runtime's real Windows files (its npm package has them for every system). */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { INSTALLED_APP_ID } from "../../src/core/app.js";
// @ts-expect-error: plain .mjs script, no types
import { readPe } from "../../scripts/pe.mjs";
// @ts-expect-error: plain .mjs script, no types
import { checkLibraries } from "../../scripts/release-windows.mjs";

const ROOT = path.resolve(import.meta.dirname, "../..");
const ORT = path.join(ROOT, "node_modules/onnxruntime-node/bin/napi-v6/win32/x64");
const RUNTIME = ["MSVCP140.dll", "MSVCP140_1.dll", "MSVCP140_ATOMIC_WAIT.dll", "VCRUNTIME140.dll", "VCRUNTIME140_1.dll"];

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "release-win-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("Windows release", () => {
  it("reads which libraries a program needs, without those loaded only when used", () => {
    const { imports } = readPe(path.join(ORT, "onnxruntime.dll"));
    expect(imports).toEqual(expect.arrayContaining([...RUNTIME, "KERNEL32.dll"]));
    expect(imports).not.toContain("DirectML.dll"); // why it need not ship
    expect(readPe(path.join(ROOT, "package.json"))).toBeNull();
  });

  it("stops when the Visual C++ runtime does not ship; beside the app is enough", () => {
    const lib = path.join(dir, "resources", "app", "onnxruntime.dll");
    fs.mkdirSync(path.dirname(lib), { recursive: true });
    fs.copyFileSync(path.join(ORT, "onnxruntime.dll"), lib);
    const none = path.join(dir, "no-system32");
    const missing = checkLibraries(dir, none) as string[];
    expect(missing).toHaveLength(RUNTIME.length);
    expect(missing.join("\n")).toContain("needs MSVCP140.dll");
    // Any valid library will do in their place.
    for (const f of RUNTIME) fs.copyFileSync(path.join(ORT, "dxcompiler.dll"), path.join(dir, f));
    expect(checkLibraries(dir, none)).toEqual([]);
  });

  it("the installed app has its own id: never to change after the first release", () => {
    expect(INSTALLED_APP_ID).toBe("app.gomnote");
  });
});
