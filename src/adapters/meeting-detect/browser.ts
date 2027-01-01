/**
 * Meeting detection, step 3: meetings in a browser (Google Meet, Zoom web). The process holding the
 * mic is the browser's helper, which says nothing about the site; so when a known browser is on
 * the mic, ask it for its tabs' URLs (AppleScript) and look for a meeting URL.
 *
 * Needs the macOS "Automation" permission per browser (the system asks once: "Gomnote muốn điều
 * khiển Google Chrome"). Refused → only web meetings are missed. Never launches a browser: the
 * script checks `is running` first. Firefox has no AppleScript tabs: not supported.
 */
import { execFile } from "node:child_process";
import { t as tr } from "../../core/i18n/index.js";

export interface Browser {
  name: string;
  /** Bundle id prefix of the process that runs the mic ("com.google.Chrome" covers its .helper). */
  mic: string;
  /** Bundle id of the app to ask for tabs. */
  app: string;
}

export interface WebMeeting {
  /** Shown in the popup: "Google Meet". */
  name: string;
  /** Regex on the tab URL; a meeting room, not the site's home page. */
  url: string;
}

export function browserOf(browsers: readonly Browser[], bundle: string): Browser | null {
  if (!bundle) return null;
  return browsers.find((b) => b.mic && bundle.startsWith(b.mic)) ?? null;
}

/** The web meeting a list of tab URLs shows (first pattern that matches any tab), or null. */
export function webMeetingOf(meetings: readonly WebMeeting[], urls: readonly string[]): string | null {
  for (const m of meetings) {
    const re = new RegExp(m.url, "i");
    if (urls.some((u) => re.test(u))) return m.name;
  }
  return null;
}

/** AppleScript: every tab URL of the browser, one per line; "" when it is not running. */
export function tabsScript(appId: string): string {
  if (!/^[\w.-]+$/.test(appId)) throw new Error(`bad bundle id: ${appId}`);
  return [
    `if application id "${appId}" is not running then return ""`,
    `tell application id "${appId}"`,
    `  set out to ""`,
    `  repeat with w in windows`,
    `    repeat with t in tabs of w`,
    `      set out to out & (URL of t) & linefeed`,
    `    end repeat`,
    `  end repeat`,
    `  return out`,
    `end tell`,
  ].join("\n");
}

/**
 * `activeOnly`: only the tab in front of each window was read (Windows, browser-windows.ts), so a match stays valid
 * while that browser holds the mic even when a later read no longer sees it.
 */
export type TabsResult = { ok: true; urls: string[]; activeOnly?: boolean } | { ok: false; denied: boolean; error: string };

/** By full path: a PATH set by whoever starts the app must not choose what runs with its permissions. */
const OSASCRIPT = "/usr/bin/osascript";

/** osascript's message for an error, and whether it is the Automation permission (-1743). */
export function tabsError(stderr: string): { denied: boolean; error: string } {
  const msg = stderr.trim().split("\n").at(-1) ?? "";
  return { denied: /-1743|not authori[sz]ed/i.test(msg), error: msg || tr("osascript failed") };
}

export function readTabs(appId: string, timeoutMs = 5000): Promise<TabsResult> {
  return new Promise((resolve) => {
    execFile(OSASCRIPT, ["-e", tabsScript(appId)], { timeout: timeoutMs }, (err, stdout, stderr) => {
      if (err) resolve({ ok: false, ...tabsError(stderr || err.message) });
      else
        resolve({
          ok: true,
          urls: stdout
            .split("\n")
            .map((s) => s.trim())
            .filter(Boolean),
        });
    });
  });
}

/** Is the browser open? (`is running` without `tell`: no Automation question.) Not installed = false. */
export function appRunning(appId: string, timeoutMs = 5000): Promise<boolean> {
  if (!/^[\w.-]+$/.test(appId)) throw new Error(`bad bundle id: ${appId}`);
  return new Promise((resolve) => {
    execFile(OSASCRIPT, ["-e", `return application id "${appId}" is running`], { timeout: timeoutMs }, (err, stdout) =>
      resolve(!err && stdout.trim() === "true"),
    );
  });
}
