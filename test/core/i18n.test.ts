/**
 * UI language (src/core/i18n/): every English key passed to t()/tr() in the UI code has a Vietnamese entry
 * with the same {placeholders}; en.json holds only plural forms of used keys; no stale entries; the
 * static HTML is covered too.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import en from "../../src/core/i18n/en.json" with { type: "json" };
import vi from "../../src/core/i18n/vi.json" with { type: "json" };
import enWindows from "../../src/core/i18n/en.windows.json" with { type: "json" };
import viWindows from "../../src/core/i18n/vi.windows.json" with { type: "json" };
import { dictsFor } from "../../src/core/i18n/index.js";
import { resolveLang, translate, type Dict } from "../../src/core/i18n/translate.js";

const root = path.resolve(import.meta.dirname, "../..");
const viDict = vi as Dict;
const enDict = en as Dict;

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? files(p) : /\.(c?ts)$/.test(e.name) ? [p] : [];
  });
}

/** First argument of calls to `fn` ("t" or its alias "tr"): always a double-quoted literal (the key). */
function keysIn(src: string, fn: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(new RegExp(`(?<![\\w.$])${fn}\\(\\s*"((?:[^"\\\\\\n]|\\\\.)*)"`, "g")))
    out.push(JSON.parse(`"${m[1]}"`) as string);
  return out;
}

/** The name a file calls the translator by: renderer scripts define `tr`; modules import `t` (maybe `as tr`). */
function translatorOf(file: string, src: string): string | null {
  if (file.includes(`${path.sep}renderer${path.sep}`)) return "tr";
  const m = /import \{[^}]*\bt(?: as (\w+))?\b[^}]*\} from "(?:\.\.?\/)+(?:core\/)?i18n\/index\.js"/.exec(src);
  return m ? (m[1] ?? "t") : null;
}

/** Text and title / placeholder / aria-label of app.html (translated at start by translateStatic). */
function htmlKeys(html: string): string[] {
  const body = html.slice(html.indexOf("<body"));
  const attrs = [...body.matchAll(/\b(?:title|placeholder|aria-label)="([^"]+)"/g)].map((m) => m[1]!);
  const text = [...body.replace(/<script[\s\S]*?<\/script>|<svg[\s\S]*?<\/svg>/g, "").matchAll(/>([^<]+)</g)]
    .map((m) => m[1]!.trim())
    .filter(Boolean);
  return [...attrs, ...text];
}

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

const used = new Set([
  // UI code: renderer scripts (their own `tr`) and modules importing src/core/i18n (other `t`s exist, e.g. pipeline timers).
  ...files(path.join(root, "src"))
    .map((f) => [f, fs.readFileSync(f, "utf8")] as const)
    .flatMap(([f, src]) => {
      const fn = translatorOf(f, src);
      return fn ? keysIn(src, fn) : [];
    }),
  ...htmlKeys(fs.readFileSync(path.join(root, "src/electron/renderer/app.html"), "utf8")),
]);

describe("i18n", () => {
  it("finds the UI text", () => {
    expect(used.size).toBeGreaterThan(400);
    expect(used.has("New recording")).toBe(true);
    expect(used.has("Search")).toBe(true); // app.html placeholder
  });

  it("has a Vietnamese entry for every key, with the same placeholders", () => {
    expect([...used].filter((k) => !(k in viDict))).toEqual([]);
    for (const k of used) expect(placeholders(viDict[k] as string), k).toEqual(placeholders(k));
  });

  it("keeps English plurals keyed by their plural form", () => {
    for (const [k, e] of Object.entries(enDict)) {
      expect(typeof e, k).toBe("object");
      const { one, other } = e as { one: string; other: string };
      expect(other).toBe(k);
      // The singular may spell the number out ("1 speaker"): {n} is optional there.
      const p = placeholders(one);
      expect(p, k).toEqual(p.includes("n") ? placeholders(k) : placeholders(k).filter((x) => x !== "n"));
    }
  });

  it("has no stale entries", () => {
    expect(Object.keys(viDict).filter((k) => !used.has(k))).toEqual([]);
    expect(Object.keys(enDict).filter((k) => !used.has(k))).toEqual([]);
  });

  it("translates with placeholders and plurals, and falls back to the English key", () => {
    expect(translate(viDict, "New recording")).toBe("Ghi âm mới");
    expect(translate(enDict, "New recording")).toBe("New recording");
    expect(translate(viDict, "no translation {x}", { x: 1 })).toBe("no translation 1");
    expect(translate(enDict, "{n} unnamed voices", { n: 1 })).toBe("1 unnamed voice");
    expect(translate(enDict, "{n} unnamed voices", { n: 3 })).toBe("3 unnamed voices");
    expect(translate(viDict, "{n} unnamed voices", { n: 3 })).toBe("3 giọng chưa có tên");
  });

  it("follows the system only when asked", () => {
    expect(resolveLang("vi", ["en-US"])).toBe("vi");
    expect(resolveLang("en", ["vi-VN"])).toBe("en");
    expect(resolveLang("system", ["vi-VN", "en-US"])).toBe("vi");
    expect(resolveLang("system", ["en-GB", "vi"])).toBe("en");
    expect(resolveLang("system", [])).toBe("en");
  });
});

describe("Windows wording", () => {
  /** Shown on macOS only: the browsers' Automation permission (webPermission), the icons and the login item's approval (general). */
  const MAC_ONLY = [
    "Show in Dock",
    "Show in menu bar",
    "Turned off in System Settings → General → Login Items. Turn {app} on there.",
    "Asking for permission to read tabs: macOS may show a dialog for each open browser; choose “Allow”.",
    "Google Meet and Zoom on the web: when a browser uses the microphone, {app} reads the tab addresses to tell whether it is a meeting (nothing is sent anywhere; macOS asks once per browser). Works with Chrome, Edge, Brave, Arc and Safari; not Firefox.",
    "No browser open. macOS will ask later.",
    "Not allowed for {browsers}. Turn it on in System Settings → Automation.",
    "Not allowed to read {browser} tabs: open System Settings → Privacy & Security → Automation and turn on {browser} for {app}.",
  ];
  /** Words of macOS. "Trash" is not one here: some texts speak of the user's other computers. */
  const MAC = /[⌘⌥⇧]|\bmac ?OS\b|\bMac(?:Book)?\b|\bFinder\b|\bDock\b|menu bar|thanh menu|System Settings|Cài đặt hệ thống/i;

  it("leaves no text about macOS on Windows", () => {
    const { en: e, vi: v } = dictsFor("win32");
    for (const k of MAC_ONLY) expect(used, k).toContain(k);
    const shown = [...used].filter((k) => !MAC_ONLY.includes(k)).flatMap((k) => [translate(e, k), translate(v, k)]);
    expect(shown.filter((s) => MAC.test(s))).toEqual([]);
  });

  it("covers only texts in use, with no new placeholder", () => {
    for (const [k, s] of [...Object.entries(enWindows), ...Object.entries(viWindows)]) {
      expect(used, k).toContain(k);
      for (const p of placeholders(s)) expect(placeholders(k), k).toContain(p);
    }
  });

  it("is not used on macOS", () => {
    expect(translate(dictsFor("darwin").en, "Search (⌘F)")).toBe("Search (⌘F)");
    expect(translate(dictsFor("darwin").vi, "Search (⌘F)")).toBe("Tìm (⌘F)");
  });
});

describe("default meeting title", () => {
  it("follows the UI language", async () => {
    const { defaultTitle } = await import("../../src/app/meetings.js");
    const { setLang } = await import("../../src/core/i18n/index.js");
    const at = new Date(2026, 11, 5, 9, 7).toISOString();
    try {
      expect(defaultTitle(at)).toBe("Meeting 09:07, Dec 5");
      setLang("vi");
      expect(defaultTitle(at)).toBe("Cuộc họp 09:07 05/12");
    } finally {
      setLang("en");
    }
  });
});

describe("pipeline errors", () => {
  it("follow the language the app passes to the CLI", async () => {
    const { SlowLlmError } = await import("../../src/core/errors.js");
    const { setLang } = await import("../../src/core/i18n/index.js");
    try {
      expect(new SlowLlmError("generation", 1.2, 3).message).toContain("writes only ~1.2 tokens/s");
      setLang("vi");
      expect(new SlowLlmError("generation", 1.2, 3).message).toContain("sinh chữ chỉ ~1,2 token/giây");
    } finally {
      setLang("en");
    }
  });
});
