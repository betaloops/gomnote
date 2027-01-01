import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeOggOpusTo48k } from "../../src/adapters/audio/decode.js";
import { oggPackets } from "../../src/adapters/audio/ogg.js";
import { oggCrc } from "../../src/adapters/audio/ogg-mux.js";
import { alignChunk, TrackAligner, type AlignedSink } from "../../src/domain/recorder/aligner.js";
import { JsonlDecoder, encodeMessage } from "../../src/adapters/recorder/native-helper/jsonl.js";
import { closeOpenParts, joinParts, sessionTrackFiles, trackParts } from "../../src/adapters/recorder/join.js";
import { OpusTrackWriter } from "../../src/adapters/recorder/opus-writer.js";
import { RecordingSession } from "../../src/adapters/recorder/session.js";
import { readSession } from "../../src/adapters/storage/sessions.js";

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rec-test-"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const sine = (n: number, hz: number, rate = 16000, amp = 0.5) =>
  Float32Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / rate));

const rms = (x: Float32Array, a = 0, b = x.length) => {
  a = Math.round(a);
  b = Math.round(b);
  let s = 0;
  for (let i = a; i < b; i++) s += x[i]! * x[i]!;
  return Math.sqrt(s / Math.max(1, b - a));
};

/** Raw Ogg pages (granule, flags, crcOk) for structural checks. */
function pages(buf: Buffer) {
  const out: { granule: bigint; flags: number; crcOk: boolean }[] = [];
  let o = 0;
  while (o + 27 <= buf.length) {
    const n = buf.readUInt8(o + 26);
    let len = 27 + n;
    for (let i = 0; i < n; i++) len += buf.readUInt8(o + 27 + i);
    const page = Buffer.from(buf.subarray(o, o + len));
    const crc = page.readUInt32LE(22);
    page.writeUInt32LE(0, 22);
    out.push({ granule: buf.readBigInt64LE(o + 6), flags: buf.readUInt8(o + 5), crcOk: oggCrc(page) === crc });
    o += len;
  }
  return out;
}

describe("OpusTrackWriter", () => {
  it("round-trips 16 kHz audio with exact length and one page per second", () => {
    const f = path.join(tmp, "t.opus");
    const w = new OpusTrackWriter(f, { X_START_MS: "0" }, { fsync: false });
    const src = sine(16000 * 2.5, 440);
    for (let i = 0; i < src.length; i += 1600) w.write(src.subarray(i, i + 1600));
    w.close();

    const buf = fs.readFileSync(f);
    const pg = pages(buf);
    expect(pg.every((p) => p.crcOk)).toBe(true);
    expect(pg[0]!.flags & 0x02).toBe(2); // BOS
    expect(pg.at(-1)!.flags & 0x04).toBe(4); // EOS
    // head, tags, 2 full 1-second audio pages, final page
    expect(pg.length).toBe(5);
    expect(pg[2]!.granule).toBe(48000n);

    const out = decodeOggOpusTo48k(buf);
    expect(out.length).toBe(2.5 * 48000);
    // Same 440 Hz tone, phase-aligned after pre-skip.
    const ref = sine(out.length, 440, 48000);
    let dot = 0;
    for (let i = 4800; i < out.length - 4800; i++) dot += out[i]! * ref[i]!;
    const corr = dot / (out.length - 9600) / (rms(out, 4800, out.length - 4800) * rms(ref, 4800, out.length - 4800));
    expect(corr).toBeGreaterThan(0.9);
  });

  it("writes silence for gaps", () => {
    const f = path.join(tmp, "g.opus");
    const w = new OpusTrackWriter(f, {}, { fsync: false });
    w.write(sine(16000, 300));
    w.writeSilence(16000);
    w.write(sine(16000, 300));
    w.close();
    const out = decodeOggOpusTo48k(fs.readFileSync(f));
    expect(out.length).toBe(3 * 48000);
    expect(rms(out, 48000 + 4800, 96000 - 4800)).toBeLessThan(0.01);
    expect(rms(out, 96000 + 4800, 144000 - 4800)).toBeGreaterThan(0.2);
  });

  it("pads an hour of silence fast, and the audio around it stays intact", () => {
    // Stop of a meeting whose capture clock was off pads the whole meeting at once, on the main process.
    const f = path.join(tmp, "h.opus");
    const w = new OpusTrackWriter(f, {}); // fsync on, as in the app
    w.write(sine(16000, 300));
    const t0 = Date.now();
    w.writeSilence(16000 * 3600 + 77);
    expect(Date.now() - t0).toBeLessThan(2000); // was ~75 s (encode every frame + fsync every page)
    w.write(sine(16000, 300));
    w.writeSilence(16000 * 2);
    w.write(sine(16000, 300));
    w.close();
    const out = decodeOggOpusTo48k(fs.readFileSync(f));
    expect(out.length).toBe((16000 * 3605 + 77) * 3);
    expect(rms(out, 48000 + 4800, 48000 * 3600)).toBeLessThan(0.001);
    const tone = (16000 * 3601 + 77) * 3;
    expect(rms(out, tone + 4800, tone + 48000 - 4800)).toBeGreaterThan(0.2);
    expect(rms(out, tone + 48000 + 4800, tone + 3 * 48000 - 4800)).toBeLessThan(0.01);
    expect(rms(out, tone + 3 * 48000 + 4800, out.length - 4800)).toBeGreaterThan(0.2);
  }, 30_000); // decoding the hour back takes ~3 s on an M1, more on a busy machine; the limit that matters is the 2 s above

  it("disk full in the middle of a page: the file ends at the last whole page", () => {
    const f = path.join(tmp, "full.opus");
    const w = new OpusTrackWriter(f, {}, { fsync: false });
    w.write(sine(16000 * 2, 440));
    const size = fs.statSync(f).size;
    const real = fs.writeSync.bind(fs) as (fd: number, b: Buffer, o: number, n: number) => number;
    let calls = 0;
    const spy = vi.spyOn(fs, "writeSync").mockImplementation(((fd: number, b: Buffer, o: number) => {
      if (calls++) throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
      return real(fd, b, o, 100); // a short write first, as on a real full disk
    }) as typeof fs.writeSync);
    expect(() => w.write(sine(16000, 440))).toThrow("ENOSPC");
    spy.mockRestore();
    w.abort();
    expect(calls).toBe(2);
    expect(fs.statSync(f).size).toBe(size);
    expect(pages(fs.readFileSync(f)).every((p) => p.crcOk)).toBe(true);
  });

  it("a file cut mid-write (crash) still decodes up to the last flushed page", () => {
    const f = path.join(tmp, "c.opus");
    const w = new OpusTrackWriter(f, {}, { fsync: false });
    w.write(sine(16000 * 3.5, 440)); // never closed: simulates a crash
    const out = decodeOggOpusTo48k(fs.readFileSync(f));
    expect(out.length).toBe(3 * 48000 - 312); // 3 flushed pages minus pre-skip
  });
});

describe("aligner", () => {
  const o = { rate: 16000, toleranceMs: 150 };
  it("leaves small jitter alone", () => {
    expect(alignChunk(1000, 1600, 16000 - 800, o)).toEqual({ pad: 0, drop: 0 });
    expect(alignChunk(1000, 1600, 16000 + 800, o)).toEqual({ pad: 0, drop: 0 });
  });
  it("pads when behind and drops when ahead", () => {
    expect(alignChunk(1000, 1600, 0, o)).toEqual({ pad: 16000, drop: 0 });
    expect(alignChunk(1000, 1600, 16000 + 4000, o)).toEqual({ pad: 0, drop: 1600 });
    expect(alignChunk(1000, 8000, 16000 + 4000, o)).toEqual({ pad: 0, drop: 4000 });
  });
  it("keeps file time equal to meeting time through a slow clock and a gap", () => {
    const sink: AlignedSink = { samples: 0, write: (p) => (sink.samples += p.length), writeSilence: (n) => (sink.samples += n) };
    const a = new TrackAligner(sink, o);
    // Device delivers 1% fewer samples than wall clock for 60 s, then a 5 s gap.
    let ms = 0;
    for (let i = 0; i < 600; i++, ms += 100) a.push(ms, new Float32Array(1584));
    ms += 5000;
    a.push(ms, new Float32Array(1600));
    expect(Math.abs(sink.samples - (ms / 1000) * 16000 - 1600)).toBeLessThanOrEqual(150 * 16);
    expect(a.stats.pads).toBeGreaterThan(1);
  });
});

describe("RecordingSession + join", () => {
  it("writes me/them aligned to meeting time and stitches a crash-restart", () => {
    const t0 = 1_700_000_000_000;
    const s = RecordingSession.create(tmp, { terms: ["project"], now: t0, fsync: false });
    // mic starts at 0 ms, loopback only at 400 ms (startup gap → silence)
    for (let ms = 0; ms < 2000; ms += 100) {
      s.onMessage({ t: "pcm", track: "me", ms, n: 1600 }, sine(1600, 300));
      if (ms >= 400) s.onMessage({ t: "pcm", track: "them", ms, n: 1600 }, sine(1600, 500));
    }
    // simulated crash: the part is never stopped
    const dir = s.dir;
    expect(readSession(dir).status).toBe("recording");
    const uid = readSession(dir).uid;
    expect(uid).toMatch(/^[0-9a-f-]{36}$/);

    // restart 5 s after t0, record 1 s more, stop
    const r = RecordingSession.resume(dir, { now: t0 + 5000, fsync: false });
    expect(r.part).toBe(1);
    expect(readSession(dir).uid).toBe(uid);
    for (let ms = 0; ms < 1000; ms += 100) {
      r.onMessage({ t: "pcm", track: "me", ms, n: 1600 }, sine(1600, 300));
      r.onMessage({ t: "pcm", track: "them", ms, n: 1600 }, sine(1600, 500));
    }
    const meta = r.stop(t0 + 6000);
    expect(meta.status).toBe("stopped");
    expect(meta.parts.map((p) => p.n)).toEqual([0, 1]);
    expect(trackParts(dir, "me")).toEqual([0, 1]);

    const files = sessionTrackFiles(dir);
    for (const track of ["me", "them"] as const) {
      const pcm = decodeOggOpusTo48k(fs.readFileSync(files[track]));
      expect(pcm.length).toBe(6 * 48000); // meeting time 0..6 s
      expect(rms(pcm, 3 * 48000, 4.9 * 48000)).toBeLessThan(0.01); // app was down
      expect(rms(pcm, 5.1 * 48000, 5.9 * 48000)).toBeGreaterThan(0.2);
    }
    const them = decodeOggOpusTo48k(fs.readFileSync(files.them));
    expect(rms(them, 0, 0.35 * 48000)).toBeLessThan(0.01); // loopback not started yet
    expect(rms(them, 0.5 * 48000, 1.5 * 48000)).toBeGreaterThan(0.2);
  });

  it("a gap in the sound leaves silence, both tracks end at the same time", () => {
    const t0 = 1_700_000_000_000;
    const s = RecordingSession.create(tmp, { terms: [], now: t0, fsync: false });
    for (let ms = 0; ms < 3000; ms += 100) {
      if (ms >= 1000 && ms < 2000) continue;
      s.onMessage({ t: "pcm", track: "me", ms, n: 1600 }, sine(1600, 300));
    }
    s.stop(t0 + 3500);
    const me = decodeOggOpusTo48k(fs.readFileSync(path.join(s.dir, "me.opus")));
    const them = decodeOggOpusTo48k(fs.readFileSync(path.join(s.dir, "them.opus")));
    expect(me.length).toBe(3.5 * 48000);
    expect(them.length).toBe(3.5 * 48000);
    expect(rms(me, 1.1 * 48000, 1.9 * 48000)).toBeLessThan(0.01);
    expect(rms(me, 2.1 * 48000, 2.9 * 48000)).toBeGreaterThan(0.2);
  });

  it("stopped, continued after a break: the break is not in the joined file", () => {
    const t0 = 1_700_000_000_000;
    const record = (s: RecordingSession, hz: number) => {
      for (let ms = 0; ms < 2000; ms += 100)
        for (const track of ["me", "them"] as const) s.onMessage({ t: "pcm", track, ms, n: 1600 }, sine(1600, hz));
    };
    const s = RecordingSession.create(tmp, { terms: [], now: t0, fsync: false });
    record(s, 300);
    s.stop(t0 + 2000);
    const lunch = t0 + 5_400_000;
    const r = RecordingSession.resume(s.dir, { now: lunch, fsync: false });
    expect(r).toMatchObject({ part: 1, offsetMs: 2000 });
    record(r, 500);
    r.stop(lunch + 2000);
    const files = sessionTrackFiles(s.dir);
    for (const track of ["me", "them"] as const) {
      const pcm = decodeOggOpusTo48k(fs.readFileSync(files[track]));
      expect(pcm.length).toBe(4 * 48000);
      expect(rms(pcm, 0.1 * 48000, 1.9 * 48000)).toBeGreaterThan(0.2);
      expect(rms(pcm, 2.1 * 48000, 3.9 * 48000)).toBeGreaterThan(0.2);
    }
  });

  it("closeOpenParts: a crashed part ends where its audio does; a missing file has no length", () => {
    const s = RecordingSession.create(tmp, { terms: [], now: 1000, fsync: false });
    for (let ms = 0; ms < 3000; ms += 100) s.onMessage({ t: "pcm", track: "me", ms, n: 1600 }, sine(1600, 300));
    const [p] = closeOpenParts(s.dir, readSession(s.dir).parts);
    expect(p!.endEpochMs! - 1000).toBeGreaterThan(1900);
    expect(p!.endEpochMs! - 1000).toBeLessThanOrEqual(3000);
    expect(closeOpenParts(path.join(tmp, "gone"), [{ n: 0, startEpochMs: 5 }])).toEqual([{ n: 0, startEpochMs: 5, endEpochMs: 5 }]);
  });

  it("joinParts handles a single part", () => {
    const f = path.join(tmp, "me.opus");
    const s = RecordingSession.create(tmp, { terms: [], now: 0, fsync: false });
    s.onMessage({ t: "pcm", track: "me", ms: 0, n: 16000 }, sine(16000, 300));
    s.stop(1000);
    const r = joinParts([path.join(s.dir, "me.opus")], f);
    expect(r.parts).toBe(1);
    expect(decodeOggOpusTo48k(fs.readFileSync(f)).length).toBe(48000);
  });
});

describe("JSON-lines transport", () => {
  it("round-trips messages split at arbitrary byte boundaries", () => {
    const pcm = sine(1600, 440);
    const bytes = Buffer.concat([
      encodeMessage({ t: "level", me: 0.5, them: 0.1 }),
      encodeMessage({ t: "pcm", track: "them", ms: 1200, n: pcm.length }, pcm),
      encodeMessage({ t: "warn", code: "no-mic" }),
    ]);
    const dec = new JsonlDecoder();
    const got = [];
    for (let i = 0; i < bytes.length; i += 7) got.push(...dec.push(bytes.subarray(i, i + 7)));
    expect(got.map((g) => g.msg.t)).toEqual(["level", "pcm", "warn"]);
    expect(got[1]!.pcm).toEqual(pcm);
  });
});

describe("demuxer sanity", () => {
  it("our pages parse with the existing demuxer", () => {
    const f = path.join(tmp, "d.opus");
    const w = new OpusTrackWriter(f, {}, { fsync: false });
    w.write(sine(3200, 200));
    w.close();
    expect([...oggPackets(fs.readFileSync(f))].length).toBeGreaterThan(2);
  });
});
