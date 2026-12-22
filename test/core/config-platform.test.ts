/** Defaults that depend on the system: meeting detection matches what that system's mic-watch reports. */
import { afterEach, describe, expect, it } from "vitest";
import { defaultConfig } from "../../src/core/config.js";
import { browserOf } from "../../src/adapters/meeting-detect/browser.js";
import { callAppOf } from "../../src/domain/meeting-detect/detector.js";

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const on = (p: NodeJS.Platform) => Object.defineProperty(process, "platform", { ...platform, value: p });

describe("meeting detection defaults", () => {
  afterEach(() => Object.defineProperty(process, "platform", platform));

  it("Windows: names from tools/mic-watch/windows (package family or exe)", () => {
    on("win32");
    const md = defaultConfig().meetingDetect;
    const app = (bundle: string) => callAppOf(md.apps, bundle)?.name ?? null;
    expect(app("MSTeams_8wekyb3d8bbwe")).toBe("Microsoft Teams");
    expect(app("teams.exe")).toBe("Microsoft Teams");
    expect(app("zoom.exe")).toBe("Zoom");
    expect(app("chrome.exe")).toBeNull();
    expect(app("electron.exe")).toBeNull(); // our own capture
    expect(browserOf(md.browsers, "chrome.exe")?.app).toBe("chrome.exe"); // --tabs takes the exe
    expect(browserOf(md.browsers, "msedge.exe")?.name).toBe("Microsoft Edge");
    expect(browserOf(md.browsers, "msedgewebview2.exe")).toBeNull(); // reported as its host by the helper
  });

  it("macOS: bundle ids, helpers included", () => {
    on("darwin");
    const md = defaultConfig().meetingDetect;
    expect(callAppOf(md.apps, "com.microsoft.teams2.helper")?.name).toBe("Microsoft Teams");
    expect(callAppOf(md.apps, "us.zoom.xos")?.name).toBe("Zoom");
    expect(md.browsers.length).toBeGreaterThan(0);
  });
});
