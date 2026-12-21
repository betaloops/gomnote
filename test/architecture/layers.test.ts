/**
 * Layers of src/ (CLAUDE.md "Structure"): core ← domain ← adapters ← pipeline ← app ← electron / cli.
 * A file may import its own layer and the ones before it, never a later one (`import type` too: a type
 * is a dependency of the design even if it costs nothing at run time). `domain` is pure: no file system,
 * processes or network (adapters/storage/ reads and writes the data files). `app` (use cases) runs without
 * Electron: electron/ wires it to windows, menus and IPC. The one adapter that needs Electron is the
 * desktop-capturer recorder source, used only by electron/.
 *
 * One file of electron/ is shared: electron/ipc/views.ts, the data the renderer receives. It is types only
 * and imports nothing, so the renderer (which compiles only src/electron) and `app` (which produces that
 * data) both use it.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const src = path.resolve(import.meta.dirname, "../../src");
const ORDER = ["core", "domain", "adapters", "pipeline", "app"] as const;

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? files(p) : /\.c?ts$/.test(e.name) ? [p] : [];
  });
}

function imports(): [from: string, to: string][] {
  const out: [string, string][] = [];
  for (const f of files(src)) {
    const text = fs.readFileSync(f, "utf8");
    // Static imports and exports, and dynamic import("…") (lazy loading is still a dependency).
    for (const m of text.matchAll(/^(?:import|export)\b[^;]*?\bfrom\s+"(\.{1,2}\/[^"]+)"|\bimport\(\s*"(\.{1,2}\/[^"]+)"\s*\)/gms)) {
      const to = path
        .resolve(path.dirname(f), (m[1] ?? m[2])!)
        .replace(/\.js$/, ".ts")
        .replace(/\.cjs$/, ".cts");
      out.push([path.relative(src, f), path.relative(src, to)]);
    }
  }
  return out;
}

const SHARED = path.join("electron", "ipc", "views.ts");
const DESKTOP = path.join("adapters", "recorder", "desktop-capturer") + path.sep;

const layer = (p: string) => p.split(path.sep)[0]!;
const rank = (p: string) => ORDER.indexOf(layer(p) as (typeof ORDER)[number]);

describe("layers", () => {
  const all = imports();

  it("every file is in a layer, electron or cli", () => {
    for (const f of files(src)) expect([...ORDER, "electron", "cli"], f).toContain(layer(path.relative(src, f)));
  });

  it("no import goes to a later layer", () => {
    const bad = all
      .filter(([a, b]) => rank(a) >= 0 && (rank(b) > rank(a) || (rank(b) < 0 && !b.startsWith(".."))))
      .filter(([a, b]) => !(layer(a) === "app" && b === SHARED))
      .map(([a, b]) => `${a} → ${b}`);
    expect(bad).toEqual([]);
  });

  it("the shared views file is types only and imports nothing", () => {
    const text = fs.readFileSync(path.join(src, SHARED), "utf8");
    expect(text).not.toMatch(/^import\b/m);
    expect(text).not.toMatch(/^export (?:const|let|function|class|enum)\b/m);
  });

  it("only electron/ and the desktop-capturer adapter import electron; only electron/ uses that adapter", () => {
    const bad = files(src)
      .map((f) => path.relative(src, f))
      .filter((f) => layer(f) !== "electron" && !f.startsWith(DESKTOP))
      .filter((f) => /^import\b[^;]*?\bfrom\s+"electron"/ms.test(fs.readFileSync(path.join(src, f), "utf8")));
    expect(bad).toEqual([]);
    // The CLI runs in plain Node (ELECTRON_RUN_AS_NODE): it must never load electron.
    expect(all.filter(([a, b]) => layer(a) !== "electron" && !a.startsWith(DESKTOP) && b.startsWith(DESKTOP))).toEqual([]);
    expect(all.filter(([a, b]) => layer(a) === "cli" && layer(b) === "electron")).toEqual([]);
  });

  it("domain does no I/O", () => {
    const io = /^import\b[^;]*?\bfrom\s+"(?:node:)?(fs|fs\/promises|child_process|os|net|http|https|electron)"/gms;
    const bad = files(path.join(src, "domain")).flatMap((f) =>
      [...fs.readFileSync(f, "utf8").matchAll(io)].map((m) => `${path.relative(src, f)} → ${m[1]}`),
    );
    expect(bad).toEqual([]);
  });
});
