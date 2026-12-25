/**
 * Windows' way of reading and writing audio files, run on macOS: the platform is mocked and the helper (tools/audio-convert, which
 * only runs on Windows) is a script that keeps its command line and its WAV format, with `afconvert` doing the work.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadAudio } from "../../src/adapters/audio/decode.js";
import { exportMeetingAudio } from "../../src/adapters/audio/export.js";
import { decodeWav, encodeWavPcm16 } from "../../src/adapters/audio/wav.js";
import { RecordingSession } from "../../src/adapters/recorder/session.js";
import { APP } from "../../src/core/app.js";

const sine = (seconds: number, hz: number, rate: number) =>
  Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => 0.4 * Math.sin((2 * Math.PI * hz * i) / rate));
const rms = (x: Float32Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);

const HELPER = `#!${process.execPath}
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const [cmd, input, out] = process.argv.slice(2);
fs.appendFileSync(__dirname + "/calls", cmd + "\\n");
if (cmd === "encode") {
  const rate = fs.readFileSync(input).readUInt32LE(24);
  if (rate !== 44100 && rate !== 48000) { console.error("Windows cannot encode AAC (0xC00D36B4)"); process.exit(1); }
  execFileSync("/usr/bin/afconvert", ["-f", "m4af", "-d", "aac", "-b", "96000", input, out]);
} else {
  const tmp = out + ".tmp";
  try { execFileSync("/usr/bin/afconvert", ["-f", "WAVE", "-d", "LEI16@44100", "-c", "1", input, tmp], { stdio: "ignore" }); }
  catch { console.error("Windows cannot read this kind of audio file"); process.exit(1); }
  const b = fs.readFileSync(tmp);
  const at = b.indexOf("data") + 8;
  const data = b.subarray(at, at + b.readUInt32LE(at - 4));
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(44100, 24); h.writeUInt32LE(88200, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(data.length, 40);
  fs.writeFileSync(out, Buffer.concat([h, data]));
}
`;

let tmp: string;
const calls = () => (fs.existsSync(path.join(tmp, "calls")) ? fs.readFileSync(path.join(tmp, "calls"), "utf8").trim().split("\n") : []);
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mf-test-"));
  const bin = path.join(tmp, "audio-convert.cjs");
  fs.writeFileSync(bin, HELPER, { mode: 0o755 });
  vi.stubEnv(`${APP.envPrefix}_AUDIO_CONVERT`, bin);
  vi.spyOn(process, "platform", "get").mockReturnValue("win32");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("audio files on Windows", () => {
  it("reads an .m4a through the helper, at 16 kHz", async () => {
    const wav = path.join(tmp, "a.wav");
    const m4a = path.join(tmp, "Họp #1 100%.m4a");
    fs.writeFileSync(wav, encodeWavPcm16(sine(2, 440, 44100), 44100));
    execFileSync("/usr/bin/afconvert", ["-f", "m4af", "-d", "aac", wav, m4a]);
    const { samples, sampleRate } = await loadAudio(m4a);
    expect(sampleRate).toBe(16000);
    expect(samples.length / 16000).toBeCloseTo(2, 1);
    expect(rms(samples.subarray(3200, 28800))).toBeCloseTo(0.4 / Math.SQRT2, 2);
    expect(calls()).toEqual(["decode"]);
  });

  it("a WAV already at 16 kHz mono needs no helper; another one does", async () => {
    const wav = path.join(tmp, "a.wav");
    fs.writeFileSync(wav, encodeWavPcm16(sine(1, 440, 16000), 16000));
    expect((await loadAudio(wav)).samples.length).toBe(16000);
    expect(calls()).toEqual([]);
    fs.writeFileSync(wav, encodeWavPcm16(sine(1, 440, 48000), 48000));
    expect((await loadAudio(wav)).samples.length).toBe(16000);
    expect(calls()).toEqual(["decode"]);
  });

  it("says which file cannot be read, in the helper's words; and what to run when the helper is missing", async () => {
    const bad = path.join(tmp, "bad.mp3");
    fs.writeFileSync(bad, "not audio");
    await expect(loadAudio(bad)).rejects.toThrow(`${bad}: Windows cannot read this kind of audio file`);
    vi.stubEnv(`${APP.envPrefix}_AUDIO_CONVERT`, path.join(tmp, "none.exe"));
    await expect(loadAudio(bad)).rejects.toThrow("node tools/audio-convert/build-windows.mjs");
  });

  it("exports a recorded meeting to .m4a, mixed at a rate Windows' encoder takes", async () => {
    const s = RecordingSession.create(tmp, { terms: [], now: 0, fsync: false });
    for (let ms = 0; ms < 1000; ms += 100) s.onMessage({ t: "pcm", track: "me", ms, n: 1600 }, sine(0.1, 300, 16000));
    for (let ms = 2000; ms < 3000; ms += 100) s.onMessage({ t: "pcm", track: "them", ms, n: 1600 }, sine(0.1, 500, 16000));
    s.stop(4000);
    const out = path.join(tmp, "Họp.m4a");
    const r = await exportMeetingAudio({ tracks: ["me", "them"].map((t) => path.join(s.dir, `${t}.opus`)) }, out);
    expect(r.seconds).toBe(4);
    expect(calls()).toEqual(["encode"]);
    const back = path.join(tmp, "back.wav");
    execFileSync("/usr/bin/afconvert", ["-f", "WAVE", "-d", "LEI16@16000", "-c", "1", out, back]);
    const { samples } = decodeWav(fs.readFileSync(back));
    expect(samples.length / 16000).toBeCloseTo(4, 1);
    expect(rms(samples.subarray(1600, 14400))).toBeGreaterThan(0.2); // me
    expect(rms(samples.subarray(17600, 30400))).toBeLessThan(0.01); // nobody
    expect(rms(samples.subarray(33600, 46400))).toBeGreaterThan(0.2); // them
    expect(fs.readdirSync(tmp).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });
});
