/**
 * Meeting detection, step 3 on Windows: the tabs of a browser on the mic, through `mic-watch.exe --tabs <exe>`
 * (tools/mic-watch/windows: UI Automation reads the address bar of each of its windows). browser.ts is macOS (AppleScript).
 *
 * Differences that matter to the caller:
 * - Only the tab in front of each window, so a meeting tab is seen while it is shown, not after the user switches away:
 *   `activeOnly` tells watch.ts to keep a match while that browser holds the mic.
 * - The address as the bar shows it, usually without the scheme ("meet.google.com/abc-defg-hij"): `withScheme`
 *   gives webMeetings' patterns (`^https://…`) the full form.
 * - No permission to ask for: never `denied`.
 */
import { execFile } from "node:child_process";
import type { TabsResult } from "./browser.js";

/** An address bar's text as a URL: "https://" added when it has no scheme. */
export function withScheme(text: string): string {
  const t = text.trim();
  return /^[a-z][\w+.-]*:\/\//i.test(t) ? t : `https://${t}`;
}

/** One line of `--tabs` output (the last one), as a TabsResult. */
export function parseTabsLine(stdout: string): TabsResult {
  const line = stdout.trim().split(/\r?\n/).at(-1) ?? "";
  let v: { t?: unknown; urls?: unknown; msg?: unknown };
  try {
    v = JSON.parse(line) as typeof v;
  } catch {
    return { ok: false, denied: false, error: line || "mic-watch --tabs: no output" };
  }
  if (v.t === "tabs" && Array.isArray(v.urls)) {
    const urls = v.urls.filter((u): u is string => typeof u === "string" && u.trim() !== "").map(withScheme);
    return { ok: true, urls, activeOnly: true };
  }
  return { ok: false, denied: false, error: typeof v.msg === "string" ? v.msg : line };
}

export function readTabsWindows(bin: string, exe: string, timeoutMs = 5000): Promise<TabsResult> {
  if (!/^[\w.-]+\.exe$/i.test(exe)) throw new Error(`bad executable name: ${exe}`);
  return new Promise((resolve) => {
    execFile(bin, ["--tabs", exe], { timeout: timeoutMs, windowsHide: true }, (err, stdout) => {
      if (stdout.trim()) resolve(parseTabsLine(stdout));
      else resolve({ ok: false, denied: false, error: err?.message ?? "mic-watch --tabs: no output" });
    });
  });
}
