/** replaceFile: over the old file; on Windows, tried again while another program has it open. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { replaceFile } from "../../src/adapters/storage/replace.js";

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const on = (p: NodeJS.Platform) => Object.defineProperty(process, "platform", { ...platform, value: p });

describe("replaceFile", () => {
  let dir: string;
  let tmp: string;
  let file: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "replace-"));
    file = path.join(dir, "a.json");
    tmp = `${file}.tmp`;
    fs.writeFileSync(file, "old");
    fs.writeFileSync(tmp, "new");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(process, "platform", platform);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** The next `times` renames fail with `code`. */
  const failing = (code: string, times: number) => {
    const real = fs.renameSync;
    return vi.spyOn(fs, "renameSync").mockImplementation((a, b) => {
      if (times-- > 0) throw Object.assign(new Error(code), { code });
      real(a, b);
    });
  };

  it("replaces the old file", () => {
    replaceFile(tmp, file);
    expect(fs.readFileSync(file, "utf8")).toBe("new");
    expect(fs.existsSync(tmp)).toBe(false);
  });

  it("Windows: waits for a file in use", () => {
    on("win32");
    const rename = failing("EPERM", 2);
    replaceFile(tmp, file);
    expect(rename).toHaveBeenCalledTimes(3);
    expect(fs.readFileSync(file, "utf8")).toBe("new");
  });

  it("gives up at once on another error, and on macOS", () => {
    on("win32");
    failing("ENOENT", 1);
    expect(() => replaceFile(tmp, file)).toThrow("ENOENT");
    vi.restoreAllMocks();
    on("darwin");
    const rename = failing("EPERM", 1);
    expect(() => replaceFile(tmp, file)).toThrow("EPERM");
    expect(rename).toHaveBeenCalledTimes(1);
  });
});
