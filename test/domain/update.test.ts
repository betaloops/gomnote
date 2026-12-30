import { describe, expect, it } from "vitest";
import { compareVersions, parseRelease, platformKey, releaseToShow } from "../../src/domain/update/release.js";

describe("latest.json", () => {
  it("reads version, url and notes; a leading v is dropped; extra fields are ignored", () => {
    expect(
      parseRelease({ version: "v0.2.0", url: "https://gomnote.app/download", notes: " Sửa lỗi ghi âm ", extra: 1 }, "win32-x64"),
    ).toEqual({
      version: "0.2.0",
      url: "https://gomnote.app/download",
      notes: "Sửa lỗi ghi âm",
    });
    expect(parseRelease({ version: "1.0.0", url: "https://gomnote.app/" }, "win32-x64")?.notes).toBe("");
  });

  it("refuses what must not show a banner: no https, bad version, not an object", () => {
    expect(() => parseRelease({ version: "0.2.0", url: "http://gomnote.app/download" }, "win32-x64")).toThrow();
    expect(() => parseRelease({ version: "0.2.0", url: "file:///etc/passwd" }, "win32-x64")).toThrow();
    expect(() => parseRelease({ version: "0.2", url: "https://gomnote.app/" }, "win32-x64")).toThrow();
    expect(() => parseRelease({ version: "0.2.0-beta", url: "https://gomnote.app/" }, "win32-x64")).toThrow();
    expect(() => parseRelease("0.2.0", "win32-x64")).toThrow();
  });

  it("each platform has its own version; one that is not listed has none, whatever the top says", () => {
    const url = "https://gomnote.app/download";
    const latest = {
      version: "0.2.0",
      url,
      notes: "old",
      platforms: {
        "darwin-arm64": { version: "0.4.0", notes: "Mac" },
        "win32-x64": { version: "0.3.0", url: "https://gomnote.app/windows" },
      },
    };
    expect(parseRelease(latest, platformKey("darwin", "arm64"))).toEqual({ version: "0.4.0", url, notes: "Mac" });
    expect(parseRelease(latest, platformKey("win32", "x64"))).toEqual({ version: "0.3.0", url: "https://gomnote.app/windows", notes: "" });
    expect(parseRelease(latest, platformKey("linux", "x64"))).toBeNull();
  });

  it("a bad entry stops only its own platform", () => {
    const platforms = { "darwin-arm64": { version: "0.4" }, "win32-x64": { version: "0.3.0" } };
    const latest = { version: "0.2.0", url: "https://gomnote.app/download", platforms };
    expect(() => parseRelease(latest, "darwin-arm64")).toThrow();
    expect(parseRelease(latest, "win32-x64")?.version).toBe("0.3.0");
  });
});

describe("versions", () => {
  it("compares numerically, not as text", () => {
    expect(compareVersions("0.10.0", "0.9.9")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
    expect(compareVersions("v1.2.3", "1.2.4")).toBeLessThan(0);
  });

  it("shows only a newer release, and not the one put aside", () => {
    const r = { version: "0.2.0", url: "https://gomnote.app/download", notes: "" };
    expect(releaseToShow("0.1.0", r)).toBe(r);
    expect(releaseToShow("0.2.0", r)).toBeNull();
    expect(releaseToShow("0.3.0", r)).toBeNull();
    expect(releaseToShow("0.1.0", r, "0.2.0")).toBeNull();
    expect(releaseToShow("0.1.0", r, "0.1.5")).toBe(r);
  });
});
