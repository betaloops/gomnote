import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { decodeOggOpusTo48k } from "../../src/adapters/audio/decode.js";
import { MockFileSource, parseMockSpec, recordMock } from "../../src/adapters/recorder/mock/mock-source.js";
import type { RecorderMessage } from "../../src/core/recorder.js";
import { readSession } from "../../src/adapters/storage/sessions.js";
import type { Pcm } from "../../src/core/types.js";

const tone = (sec: number, amp = 0.3): Pcm => {
  const s = new Float32Array(Math.round(sec * 16000));
  for (let i = 0; i < s.length; i++) s[i] = amp * Math.sin((2 * Math.PI * 440 * i) / 16000);
  return { samples: s, sampleRate: 16000 };
};

describe("parseMockSpec", () => {
  it("one file goes to them", () => {
    expect(parseMockSpec("a.m4a")).toEqual({ them: "a.m4a" });
  });
  it("per-track files", () => {
    expect(parseMockSpec("me=a.wav,them=b.opus")).toEqual({ me: "a.wav", them: "b.opus" });
    expect(() => parseMockSpec("me=a.wav,x=b")).toThrow(/bad part/);
  });
  it("a session folder replays its tracks", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mock-"));
    fs.writeFileSync(path.join(dir, "them.opus"), "");
    expect(parseMockSpec(dir)).toEqual({ them: path.join(dir, "them.opus") });
  });
});

describe("MockFileSource", () => {
  it("sends contiguous frames per track, silence for a missing track, and levels", async () => {
    const msgs: { m: RecorderMessage; n?: number }[] = [];
    const src = new MockFileSource({ them: "x" }, { speed: 0, load: async () => tone(1.05) });
    await src.start({ onMessage: (m, pcm) => msgs.push({ m, n: pcm?.length }) }, Date.now());
    await src.ended;
    const pcm = msgs.filter((x) => x.m.t === "pcm") as { m: Extract<RecorderMessage, { t: "pcm" }>; n: number }[];
    const them = pcm.filter((x) => x.m.track === "them");
    const me = pcm.filter((x) => x.m.track === "me");
    expect(them).toHaveLength(11);
    expect(them.map((x) => x.m.ms).slice(0, 3)).toEqual([0, 100, 200]);
    expect(them.reduce((a, x) => a + x.n, 0)).toBe(16800);
    expect(me).toHaveLength(11);
    const lv = msgs.filter((x) => x.m.t === "level").map((x) => x.m as Extract<RecorderMessage, { t: "level" }>);
    expect(lv).toHaveLength(11);
    expect(lv[0]!.me).toBe(0);
    expect(lv[0]!.them).toBeGreaterThan(0.5);
    expect(src.sentMs).toBe(1100);
  });

  it("real time: stop() ends it early", async () => {
    let n = 0;
    const src = new MockFileSource({ them: "x" }, { speed: 1, load: async () => tone(10) });
    await src.start({ onMessage: (m) => void (m.t === "level" && n++) }, Date.now());
    await new Promise((r) => setTimeout(r, 350));
    await src.stop();
    await src.ended;
    expect(n).toBeGreaterThanOrEqual(2);
    expect(n).toBeLessThanOrEqual(5);
  });
});

describe("recordMock (same recorder → opus → session path as the app)", () => {
  it("writes me.opus + them.opus of the file's length and a stopped session", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mockrec-"));
    const dir = await recordMock(root, "me=a,them=b", { speed: 0, terms: ["project"], title: "t", load: async () => tone(3) });
    const meta = readSession(dir);
    expect(meta.status).toBe("stopped");
    expect(meta.terms).toEqual(["project"]);
    expect(meta.parts[0]!.endEpochMs! - meta.parts[0]!.startEpochMs).toBe(3000);
    for (const t of ["me", "them"]) {
      const pcm48 = decodeOggOpusTo48k(fs.readFileSync(path.join(dir, `${t}.opus`)));
      expect(Math.abs(pcm48.length / 48000 - 3)).toBeLessThan(0.05);
    }
  });
});
