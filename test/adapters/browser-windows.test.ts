/** Windows tab reading: what `mic-watch.exe --tabs` prints, turned into a TabsResult the detector can match. */
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../../src/core/config.js";
import { webMeetingOf } from "../../src/adapters/meeting-detect/browser.js";
import { parseTabsLine, readTabsWindows, withScheme } from "../../src/adapters/meeting-detect/browser-windows.js";

describe("withScheme", () => {
  it("adds https:// to what the address bar shows, keeps a scheme that is there", () => {
    expect(withScheme("meet.google.com/abc-defg-hij")).toBe("https://meet.google.com/abc-defg-hij");
    expect(withScheme(" https://us02web.zoom.us/wc/1/join ")).toBe("https://us02web.zoom.us/wc/1/join");
    expect(withScheme("http://localhost:3000/")).toBe("http://localhost:3000/");
  });
});

describe("parseTabsLine", () => {
  it("reads the tabs line: URLs with a scheme, marked as the tab in front only", () => {
    const r = parseTabsLine('{"t":"tabs","urls":["meet.google.com/abc-defg-hij","",  "mail.google.com/mail/u/0/"]}\n');
    expect(r).toEqual({
      ok: true,
      activeOnly: true,
      urls: ["https://meet.google.com/abc-defg-hij", "https://mail.google.com/mail/u/0/"],
    });
    if (r.ok) expect(webMeetingOf(defaultConfig().meetingDetect.webMeetings, r.urls)).toBe("Google Meet");
  });
  it("an error line or garbage is an error, never a refused permission", () => {
    expect(parseTabsLine('{"msg":"Windows không cho dùng UI Automation.","t":"error"}')).toEqual({
      ok: false,
      denied: false,
      error: "Windows không cho dùng UI Automation.",
    });
    expect(parseTabsLine("garbage")).toEqual({ ok: false, denied: false, error: "garbage" });
  });
});

describe("readTabsWindows", () => {
  it("refuses anything but an executable name (it goes on a command line)", () => {
    expect(() => readTabsWindows("mic-watch.exe", "chrome.exe & calc")).toThrow();
  });
  it("a helper that cannot start is an error result", async () => {
    const r = await readTabsWindows("/nonexistent/mic-watch.exe", "chrome.exe", 2000);
    expect(r.ok).toBe(false);
  });
});
