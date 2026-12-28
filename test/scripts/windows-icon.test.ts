/** assets/icon.ico (scripts/make-ico.mjs): the sizes Windows asks for, each a readable image. */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error: plain .mjs script, no types
import { appAssets } from "../../scripts/stage-app.mjs";

const ROOT = path.resolve(import.meta.dirname, "../..");
const ico = fs.readFileSync(path.join(ROOT, "assets/icon.ico"));

describe("icon.ico", () => {
  it("has every size, up to a 256 px PNG", () => {
    const n = ico.readUInt16LE(4);
    const images = Array.from({ length: n }, (_, i) => {
      const e = 6 + 16 * i;
      const at = ico.readUInt32LE(e + 12);
      return { size: ico[e] || 256, data: ico.subarray(at, at + ico.readUInt32LE(e + 8)), bytes: ico.readUInt32LE(e + 8) };
    });
    expect(images.map((x) => x.size)).toEqual([16, 20, 24, 32, 40, 48, 64, 256]);
    for (const { size, data, bytes } of images) {
      expect(data.length, `${size}`).toBe(bytes);
      if (size === 256) expect(data.subarray(1, 4).toString()).toBe("PNG");
      else expect([data.readUInt32LE(0), data.readInt32LE(4), data.readInt32LE(8)]).toEqual([40, size, size * 2]);
    }
  });
});

describe("images shipped with the Windows app", () => {
  it("has every image the window and the tray open", () => {
    const used = ["windows.ts", "tray-icon.ts"].flatMap((f) => {
      const code = fs.readFileSync(path.join(ROOT, "src/electron/main", f), "utf8");
      return [...code.matchAll(/"([\w@-]+\.(?:ico|png))"/g)].map((m) => m[1]);
    });
    expect([...new Set(used)].sort()).toEqual(["icon.ico", "icon.png"]);
    expect(appAssets("win32")).toEqual(expect.arrayContaining(used));
  });
});
