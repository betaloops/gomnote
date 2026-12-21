import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PrefsFile } from "../../src/app/prefs.js";
import { UpdateService } from "../../src/app/update.js";
import type { Release } from "../../src/domain/update/release.js";

function setup(latest: () => Promise<Release>) {
  const prefs = new PrefsFile(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "upd-")), "app-state.json"), false);
  const changes: (string | null)[] = [];
  const logs: string[] = [];
  const s = new UpdateService({
    current: "0.1.0",
    fetch: latest,
    prefs,
    onChange: (r) => changes.push(r?.version ?? null),
    log: (m) => logs.push(m),
  });
  return { s, prefs, changes, logs };
}
const rel = (version: string): Release => ({ version, url: "https://gomnote.app/download", notes: "" });

describe("UpdateService", () => {
  it("tells about a newer version once, and nothing about the same one", async () => {
    const { s, changes } = setup(async () => rel("0.2.0"));
    await s.check();
    await s.check();
    expect(s.available?.version).toBe("0.2.0");
    expect(changes).toEqual(["0.2.0"]);
    const same = setup(async () => rel("0.1.0"));
    await same.s.check();
    expect(same.s.available).toBeNull();
    expect(same.changes).toEqual([]);
  });

  it("“Later” hides that version for good; a later one shows again", async () => {
    let v = "0.2.0";
    const { s, prefs, changes } = setup(async () => rel(v));
    await s.check();
    s.dismiss();
    expect(s.available).toBeNull();
    expect(prefs.read().updateSkipped).toBe("0.2.0");
    await s.check();
    expect(s.available).toBeNull();
    v = "0.3.0";
    await s.check();
    expect(changes).toEqual(["0.2.0", null, "0.3.0"]);
  });

  it("a failed check is logged and keeps what was shown", async () => {
    let fail = false;
    const { s, logs } = setup(async () => {
      if (fail) throw new Error("offline");
      return rel("0.2.0");
    });
    await s.check();
    fail = true;
    await s.check();
    expect(s.available?.version).toBe("0.2.0");
    expect(logs.at(-1)).toContain("offline");
  });
});
