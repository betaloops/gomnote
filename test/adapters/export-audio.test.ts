import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { exportMeetingAudio, mixOpusToWav } from "../../src/adapters/audio/export.js";
import { loadAudio } from "../../src/adapters/audio/decode.js";
import { decodeWav } from "../../src/adapters/audio/wav.js";
import { RecordingSession } from "../../src/adapters/recorder/session.js";

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "export-test-"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const sine = (n: number, hz: number) => Float32Array.from({ length: n }, (_, i) => 0.4 * Math.sin((2 * Math.PI * hz * i) / 16000));
const rms = (x: Float32Array, a: number, b: number) => {
  let s = 0;
  for (let i = a; i < b; i++) s += x[i]! ** 2;
  return Math.sqrt(s / (b - a));
};

/** "Tôi" speaks 0–1s, "Họ" 2–3s, meeting 4s long. */
function meeting(): string {
  const s = RecordingSession.create(tmp, { terms: [], now: 0, fsync: false });
  for (let ms = 0; ms < 1000; ms += 100) s.onMessage({ t: "pcm", track: "me", ms, n: 1600 }, sine(1600, 300));
  for (let ms = 2000; ms < 3000; ms += 100) s.onMessage({ t: "pcm", track: "them", ms, n: 1600 }, sine(1600, 500));
  s.stop(4000);
  return s.dir;
}

describe("export audio", () => {
  it("mixes me + them in meeting time, as long as the meeting", () => {
    const dir = meeting();
    const wav = path.join(tmp, "mix.wav");
    const r = mixOpusToWav([path.join(dir, "me.opus"), path.join(dir, "them.opus")], wav);
    expect(r.seconds).toBe(4);
    const { samples, sampleRate } = decodeWav(fs.readFileSync(wav));
    expect(sampleRate).toBe(16000);
    expect(samples.length).toBe(4 * 16000);
    expect(rms(samples, 1600, 14400)).toBeGreaterThan(0.2); // me
    expect(rms(samples, 17600, 30400)).toBeLessThan(0.01); // nobody
    expect(rms(samples, 33600, 46400)).toBeGreaterThan(0.2); // them
    expect(rms(samples, 49600, 64000)).toBeLessThan(0.01);
  });

  it("encodes to .m4a (afconvert, AAC) under the chosen name only when done", async () => {
    const dir = meeting();
    const out = path.join(tmp, "Họp.m4a");
    await exportMeetingAudio({ tracks: [path.join(dir, "me.opus"), path.join(dir, "them.opus")] }, out);
    const pcm = await loadAudio(out);
    expect(pcm.samples.length / 16000).toBeCloseTo(4, 1);
    expect(rms(pcm.samples, 33600, 46400)).toBeGreaterThan(0.2);
    expect(fs.readdirSync(tmp).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("an imported meeting: its source file as is; a failure leaves nothing behind", async () => {
    const src = path.join(tmp, "source.mp3");
    fs.writeFileSync(src, "ID3 not really");
    await exportMeetingAudio({ source: src }, path.join(tmp, "out.mp3"));
    expect(fs.readFileSync(path.join(tmp, "out.mp3"), "utf8")).toBe("ID3 not really");
    await expect(exportMeetingAudio({ tracks: [src] }, path.join(tmp, "bad.m4a"))).rejects.toThrow();
    expect(fs.existsSync(path.join(tmp, "bad.m4a"))).toBe(false);
    expect(fs.readdirSync(tmp).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });
});
