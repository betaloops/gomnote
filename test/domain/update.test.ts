import { describe, expect, it } from "vitest";
import { compareVersions, parseRelease, releaseToShow } from "../../src/domain/update/release.js";

describe("latest.json", () => {
  it("reads version, url and notes; a leading v is dropped; extra fields are ignored", () => {
    expect(parseRelease({ version: "v0.2.0", url: "https://gomnote.app/download", notes: " Sửa lỗi ghi âm ", extra: 1 })).toEqual({
      version: "0.2.0",
      url: "https://gomnote.app/download",
      notes: "Sửa lỗi ghi âm",
    });
    expect(parseRelease({ version: "1.0.0", url: "https://gomnote.app/" }).notes).toBe("");
  });

  it("refuses what must not show a banner: no https, bad version, not an object", () => {
    expect(() => parseRelease({ version: "0.2.0", url: "http://gomnote.app/download" })).toThrow();
    expect(() => parseRelease({ version: "0.2.0", url: "file:///etc/passwd" })).toThrow();
    expect(() => parseRelease({ version: "0.2", url: "https://gomnote.app/" })).toThrow();
    expect(() => parseRelease({ version: "0.2.0-beta", url: "https://gomnote.app/" })).toThrow();
    expect(() => parseRelease("0.2.0")).toThrow();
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
