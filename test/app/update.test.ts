import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PrefsFile } from "../../src/app/prefs.js";
import { RESTART_AFTER_MS, UPDATE_TRIES, UpdateService, type SelfUpdate } from "../../src/app/update.js";
import type { Release } from "../../src/domain/update/release.js";

function setup(latest: () => Promise<Release | null>) {
  const prefs = new PrefsFile(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "upd-")), "app-state.json"), false);
  const changes: (string | null)[] = [];
  const logs: string[] = [];
  const s = new UpdateService({
    current: "0.1.0",
    fetch: latest,
    prefs,
    self: null,
    settings: () => ({ install: true, restart: false }),
    recording: () => false,
    working: () => false,
    inUse: () => false,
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
    const none = setup(async () => null);
    await none.s.check();
    expect(none.changes).toEqual([]);
    expect(none.logs.at(-1)).toContain("none for this platform");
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

describe("UpdateService, a copy that can replace itself", () => {
  const zip = { url: "https://example.com/a.zip", bytes: 10, sha256: "0".repeat(64) };
  const file = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "upd-")), "app-state.json");
  const settled = () => new Promise((r) => setTimeout(r, 0));

  function installing(o: { latest?: () => Release; prepare?: SelfUpdate["prepare"]; prefsFile?: string } = {}) {
    const prefs = new PrefsFile(o.prefsFile ?? file(), false);
    const app = { recording: false, working: false, inUse: false, install: true, restart: false };
    const at: (number | null)[] = [];
    const shown: string[] = [];
    const prepared: string[] = [];
    let restarts = 0;
    const s = new UpdateService({
      current: "0.1.0",
      fetch: async () => (o.latest ?? (() => ({ ...rel("0.2.0"), file: zip })))(),
      prefs,
      self: {
        prepare: async (r, f, signal) => {
          prepared.push(r.version);
          await o.prepare?.(r, f, signal);
        },
        restart: () => restarts++,
      },
      settings: () => app,
      recording: () => app.recording,
      working: () => app.working,
      inUse: () => app.inUse,
      onChange: (r, ready, restartAt) => {
        shown.push(r ? `${r.version}${ready ? " ready" : ""}${restartAt ? " restarting" : ""}` : "-");
        at.push(restartAt);
      },
      log: () => {},
    });
    return { s, prefs, app, at, shown, prepared, restarts: () => restarts };
  }

  it("says nothing while it downloads, then that it is ready; prepares a version once", async () => {
    const t = installing();
    await t.s.check();
    expect(t.shown).toEqual([]);
    await settled();
    await t.s.check();
    await settled();
    expect(t.shown).toEqual(["0.2.0 ready"]);
    expect(t.prepared).toEqual(["0.2.0"]);
  });

  it("only tells when the release has no file, or the file could not be prepared; the next check tries again", async () => {
    const none = installing({ latest: () => rel("0.2.0") });
    await none.s.check();
    expect(none.shown).toEqual(["0.2.0"]);
    expect(none.prepared).toEqual([]);

    let broken = true;
    const t = installing({
      prepare: async () => {
        if (broken) throw new Error("damaged");
      },
    });
    await t.s.check();
    await settled();
    t.s.appChanged();
    await settled();
    expect(t.shown).toEqual(["0.2.0"]);
    expect(t.prepared).toHaveLength(1);
    t.s.restart();
    expect(t.restarts()).toBe(0);
    broken = false;
    await t.s.check();
    await settled();
    expect(t.shown.at(-1)).toBe("0.2.0 ready");
  });

  it("does not download while recording: waits, or stops and goes on afterwards", async () => {
    const t = installing({
      prepare: (_r, _f, signal) =>
        new Promise((ok, no) => {
          if (t.prepared.length > 1) return ok();
          signal.addEventListener("abort", () => no(new Error("aborted")));
        }),
    });
    t.app.recording = true;
    await t.s.check();
    expect(t.prepared).toEqual([]);
    t.app.recording = false;
    t.s.appChanged();
    expect(t.prepared).toHaveLength(1);
    t.app.recording = true;
    t.s.appChanged();
    await settled();
    expect(t.prepared).toHaveLength(1);
    expect(t.shown).toEqual([]);
    t.app.recording = false;
    t.s.appChanged();
    await settled();
    expect(t.prepared).toHaveLength(2);
    expect(t.shown).toEqual(["0.2.0 ready"]);
  });

  it("restarts only when ready and nothing would be cut off", async () => {
    const t = installing();
    t.s.restart();
    await t.s.check();
    await settled();
    t.app.working = true;
    t.s.restart();
    expect(t.restarts()).toBe(0);
    t.app.working = false;
    t.s.restart();
    expect(t.restarts()).toBe(1);
  });

  it("“Later” hides a ready version for this run only, and a skipped notice does not stop the installation", async () => {
    const t = installing();
    t.prefs.write({ updateSkipped: "0.2.0" });
    await t.s.check();
    await settled();
    t.s.dismiss();
    await t.s.check();
    expect(t.shown).toEqual(["0.2.0 ready", "-"]);
  });

  it("moves on to a version released while another one waits; keeps the one waiting if that fails", async () => {
    let v = "0.2.0";
    const t = installing({
      latest: () => ({ ...rel(v), file: zip }),
      prepare: async (r) => {
        if (r.version === "0.4.0") throw new Error("offline");
      },
    });
    for (v of ["0.2.0", "0.3.0", "0.4.0"]) {
      await t.s.check();
      await settled();
    }
    expect(t.shown).toEqual(["0.2.0 ready", "0.3.0 ready"]);
    expect(t.prepared).toEqual(["0.2.0", "0.3.0", "0.4.0"]);
  });

  it("prepared in several launches and still the old version: only tells", async () => {
    const prefsFile = file();
    for (let i = 0; i < UPDATE_TRIES; i++) {
      const t = installing({ prefsFile });
      await t.s.check();
      await settled();
      expect(t.shown).toEqual(["0.2.0 ready"]);
    }
    const t = installing({ prefsFile });
    await t.s.check();
    await settled();
    expect(t.shown).toEqual(["0.2.0"]);
    expect(t.prepared).toEqual([]);
  });

  it("“Download updates automatically” off: only tells; turned off during a download, stops it; on again, goes on", async () => {
    const off = installing();
    off.app.install = false;
    await off.s.check();
    expect(off.shown).toEqual(["0.2.0"]);
    expect(off.prepared).toEqual([]);

    const t = installing({
      prepare: (_r, _f, signal) =>
        new Promise((ok, no) => {
          if (t.prepared.length > 1) return ok();
          signal.addEventListener("abort", () => no(new Error("aborted")));
        }),
    });
    await t.s.check();
    t.app.install = false;
    t.s.settingsChanged();
    await settled();
    expect(t.shown).toEqual(["0.2.0"]);
    t.app.install = true;
    t.s.settingsChanged();
    await settled();
    expect(t.shown).toEqual(["0.2.0", "-", "0.2.0 ready"]);
  });

  describe("“Restart automatically”", () => {
    afterEach(() => void vi.useRealTimers());
    const ready = async () => {
      vi.useFakeTimers();
      const t = installing();
      t.app.restart = true;
      await t.s.check();
      await vi.advanceTimersByTimeAsync(0);
      return t;
    };

    it("counts down once ready, then restarts once", async () => {
      const t = await ready();
      expect(t.shown.at(-1)).toBe("0.2.0 ready restarting");
      expect(t.at.at(-1)).toBe(Date.now() + RESTART_AFTER_MS);
      vi.advanceTimersByTime(RESTART_AFTER_MS - 1);
      expect(t.restarts()).toBe(0);
      vi.advanceTimersByTime(1);
      expect(t.restarts()).toBe(1);
      vi.advanceTimersByTime(RESTART_AFTER_MS * 2);
      expect(t.restarts()).toBe(1);
    });

    it("gives way to a meeting, notes being made or typed, and starts over afterwards", async () => {
      const t = await ready();
      for (const what of ["working", "inUse"] as const) {
        vi.advanceTimersByTime(RESTART_AFTER_MS - 1000);
        t.app[what] = true;
        t.s.appChanged();
        expect(t.shown.at(-1)).toBe("0.2.0 ready");
        vi.advanceTimersByTime(RESTART_AFTER_MS * 10);
        expect(t.restarts()).toBe(0);
        t.app[what] = false;
        t.s.appChanged();
        expect(t.at.at(-1)).toBe(Date.now() + RESTART_AFTER_MS);
      }
    });

    it("cancelled: not in this run; it is still installed on quit", async () => {
      const t = await ready();
      t.s.dismiss();
      t.s.appChanged();
      vi.advanceTimersByTime(RESTART_AFTER_MS * 10);
      expect(t.restarts()).toBe(0);
      expect(t.shown.at(-1)).toBe("-");
    });

    it("switched on while one is ready, or off during the countdown: takes effect at once", async () => {
      const t = await ready();
      t.app.restart = false;
      t.s.settingsChanged();
      vi.advanceTimersByTime(RESTART_AFTER_MS * 2);
      expect(t.restarts()).toBe(0);
      t.app.restart = true;
      t.s.settingsChanged();
      vi.advanceTimersByTime(RESTART_AFTER_MS);
      expect(t.restarts()).toBe(1);
    });
  });
});
