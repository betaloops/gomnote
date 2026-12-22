import { afterEach, describe, expect, it } from "vitest";
import { defaultConfig } from "../../src/core/config.js";
import { browserOf, tabsError, tabsScript, webMeetingOf, type TabsResult } from "../../src/adapters/meeting-detect/browser.js";
import type { DetectEvent } from "../../src/domain/meeting-detect/detector.js";
import { MicWatch } from "../../src/adapters/meeting-detect/watch.js";

const md = defaultConfig().meetingDetect;
const chromeMic = { pid: 1, bundle: "com.google.Chrome.helper" };

describe("browserOf", () => {
  it("maps the mic process to the browser to ask", () => {
    expect(browserOf(md.browsers, "com.google.Chrome.helper")?.app).toBe("com.google.Chrome");
    expect(browserOf(md.browsers, "com.apple.WebKit.GPU")?.app).toBe("com.apple.Safari");
    expect(browserOf(md.browsers, "us.zoom.xos")).toBeNull();
    expect(browserOf(md.browsers, "")).toBeNull();
  });
});

describe("webMeetingOf", () => {
  it("finds a Meet room, not Meet's home page", () => {
    expect(webMeetingOf(md.webMeetings, ["https://mail.google.com/", "https://meet.google.com/abc-defg-hij?authuser=0"])).toBe(
      "Google Meet",
    );
    expect(webMeetingOf(md.webMeetings, ["https://meet.google.com/", "https://meet.google.com/landing"])).toBeNull();
    expect(webMeetingOf(md.webMeetings, ["https://us02web.zoom.us/wc/123456/join"])).toBe("Zoom");
    expect(webMeetingOf(md.webMeetings, ["https://zoom.us/pricing"])).toBeNull();
  });
});

describe("tabsScript / tabsError", () => {
  it("never launches the browser and refuses odd bundle ids", () => {
    expect(tabsScript("com.google.Chrome").split("\n")[0]).toBe('if application id "com.google.Chrome" is not running then return ""');
    expect(() => tabsScript('x" & do shell script "y')).toThrow();
  });
  it("recognizes the Automation refusal", () => {
    expect(tabsError("execution error: Not authorized to send Apple events to Google Chrome. (-1743)").denied).toBe(true);
    expect(tabsError("execution error: Google Chrome got an error: something (-1728)").denied).toBe(false);
  });
});

describe("MicWatch with browsers", () => {
  let w: MicWatch | null = null;
  afterEach(() => w?.stop());
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  function watch(tabs: () => TabsResult) {
    const events: DetectEvent[] = [];
    const errors: unknown[] = [];
    const asked: string[] = [];
    w = new MicWatch(
      "/nonexistent",
      { apps: md.apps, minMs: 0, endGraceMs: 0 },
      { onEvent: (e) => events.push(e), onChange: () => {}, onError: () => {}, onWebError: (e) => errors.push(e) },
      {
        browsers: md.browsers,
        meetings: md.webMeetings,
        readTabs: async (id) => {
          asked.push(id);
          return tabs();
        },
      },
    );
    return { events, errors, asked };
  }

  it("a browser on the mic with a Meet tab is a Google Meet meeting", async () => {
    const t = watch(() => ({ ok: true, urls: ["https://meet.google.com/abc-defg-hij"] }));
    w!.onMic([chromeMic]);
    await wait(20);
    expect(t.asked).toEqual(["com.google.Chrome"]);
    expect(t.events.map((e) => `${e.type} ${e.app}`)).toEqual(["start Google Meet"]);
    w!.onMic([]);
    w!.detector.tick(Date.now() + 1);
    expect(w!.detector.active()).toEqual([]);
  });

  it("a browser on the mic without a meeting tab is nothing; no browser = no question", async () => {
    const t = watch(() => ({ ok: true, urls: ["https://www.youtube.com/"] }));
    w!.onMic([{ pid: 2, bundle: "us.zoom.xos" }]);
    await wait(20);
    expect(t.asked).toEqual([]);
    w!.onMic([chromeMic]);
    await wait(20);
    expect(t.asked).toEqual(["com.google.Chrome"]);
    expect(t.events.map((e) => `${e.type} ${e.app}`)).toEqual(["start Zoom", "end Zoom"]); // Zoom left the mic, Chrome has no meeting
  });

  it("reports a refused permission, and its end", async () => {
    let denied = true;
    const t = watch(() => (denied ? { ok: false, denied: true, error: "(-1743)" } : { ok: true, urls: [] }));
    w!.onMic([chromeMic]);
    await wait(20);
    expect(t.errors).toEqual([{ browser: "Google Chrome", denied: true, error: "(-1743)" }]);
    denied = false;
    w!.onMic([chromeMic, { pid: 3, bundle: "com.google.Chrome.helper" }]);
    await wait(20);
    expect(t.errors.at(-1)).toBeNull();
  });

  it("only the tab in front (Windows): a match holds while the browser keeps the mic, not after", async () => {
    let urls = ["https://meet.google.com/abc-defg-hij"];
    const t = watch(() => ({ ok: true, urls, activeOnly: true }));
    w!.onMic([chromeMic]);
    await wait(20);
    urls = ["https://mail.google.com/"]; // switched tab mid-meeting
    w!.onMic([chromeMic]);
    await wait(20);
    w!.detector.tick(Date.now() + 1);
    expect(t.events.map((e) => `${e.type} ${e.app}`)).toEqual(["start Google Meet"]);
    w!.onMic([]); // left the meeting: the browser released the mic
    w!.detector.tick(Date.now() + 1);
    w!.onMic([chromeMic]); // the mic again, the meeting tab not in front: no meeting
    await wait(20);
    w!.detector.tick(Date.now() + 1);
    expect(t.events.map((e) => `${e.type} ${e.app}`)).toEqual(["start Google Meet", "end Google Meet"]);
  });

  it("all tabs read (macOS): the meeting tab gone means the meeting is gone", async () => {
    let urls = ["https://meet.google.com/abc-defg-hij"];
    const t = watch(() => ({ ok: true, urls }));
    w!.onMic([chromeMic]);
    await wait(20);
    urls = ["https://mail.google.com/"];
    w!.onMic([chromeMic]);
    await wait(20);
    w!.detector.tick(Date.now() + 1);
    expect(t.events.map((e) => `${e.type} ${e.app}`)).toEqual(["start Google Meet", "end Google Meet"]);
  });
});
