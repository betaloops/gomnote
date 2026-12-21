import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decodeOggOpusTo48k } from "../../src/adapters/audio/decode.js";
import { getMeeting, playbackFile } from "../../src/app/meetings.js";
import { audioType, fileResponse, parseRange } from "../../src/electron/media.js";
import { RecordingSession } from "../../src/adapters/recorder/session.js";
import { readSession, SessionRepo } from "../../src/adapters/storage/sessions.js";

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "play-test-"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("parseRange", () => {
  it("open, closed and suffix ranges; out of range = 416; malformed = whole file", () => {
    expect(parseRange(null, 100)).toBeNull();
    expect(parseRange("bytes=0-", 100)).toEqual({ start: 0, end: 99 });
    expect(parseRange("bytes=10-19", 100)).toEqual({ start: 10, end: 19 });
    expect(parseRange("bytes=90-500", 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange("bytes=-10", 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange("bytes=-500", 100)).toEqual({ start: 0, end: 99 });
    expect(parseRange("bytes=100-", 100)).toBe("bad");
    expect(parseRange("bytes=20-10", 100)).toBe("bad");
    expect(parseRange("bytes=0-1,5-6", 100)).toBeNull();
    expect(parseRange("items=0-1", 100)).toBeNull();
  });
});

describe("fileResponse", () => {
  it("answers a Range request with 206 and exactly those bytes", async () => {
    const f = path.join(tmp, "a.opus");
    fs.writeFileSync(f, Buffer.from([...Array(100).keys()]));
    const whole = fileResponse(f, null);
    expect(whole.status).toBe(200);
    expect(whole.headers.get("accept-ranges")).toBe("bytes");
    expect(whole.headers.get("content-type")).toBe("audio/ogg");
    expect((await whole.arrayBuffer()).byteLength).toBe(100);
    const part = fileResponse(f, "bytes=10-14");
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 10-14/100");
    expect(part.headers.get("content-length")).toBe("5");
    expect([...new Uint8Array(await part.arrayBuffer())]).toEqual([10, 11, 12, 13, 14]);
    const bad = fileResponse(f, "bytes=200-");
    expect(bad.status).toBe(416);
    expect(bad.headers.get("content-range")).toBe("bytes */100");
  });

  it("content type from the extension (imported files)", () => {
    expect(audioType("source.m4a")).toBe("audio/mp4");
    expect(audioType("source.MP3")).toBe("audio/mpeg");
    expect(audioType("x.unknown")).toBe("application/octet-stream");
  });
});

describe("playbackFile", () => {
  const sine = (n: number) => Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / 16000));

  it("a recorded meeting plays me + them; nothing for an unknown track", () => {
    const s = RecordingSession.create(tmp, { terms: [], now: 0, fsync: false });
    s.onMessage({ t: "pcm", track: "me", ms: 0, n: 1600 }, sine(1600));
    s.stop(1000);
    expect(getMeeting(tmp, s.id)?.audio).toEqual(["me", "them"]);
    expect(playbackFile(tmp, s.id, "me")).toBe(path.join(s.dir, "me.opus"));
    expect(playbackFile(tmp, s.id, "mixed")).toBeNull();
  });

  it("an imported meeting plays its source file", () => {
    const src = path.join(tmp, "in.m4a");
    fs.writeFileSync(src, "x");
    const dir = new SessionRepo(path.join(tmp, "rec")).importFile(src, { durationSec: 1, terms: [] });
    const id = readSession(dir).id;
    expect(getMeeting(path.join(tmp, "rec"), id)?.audio).toEqual(["mixed"]);
    expect(playbackFile(path.join(tmp, "rec"), id, "mixed")).toBe(path.join(dir, "source.m4a"));
    expect(playbackFile(path.join(tmp, "rec"), id, "me")).toBeNull();
  });

  it("a crash-restarted meeting is stitched once, in meeting time", () => {
    const s = RecordingSession.create(tmp, { terms: [], now: 0, fsync: false });
    s.onMessage({ t: "pcm", track: "me", ms: 0, n: 16000 }, sine(16000));
    const r = RecordingSession.resume(s.dir, { now: 3000, fsync: false });
    r.onMessage({ t: "pcm", track: "me", ms: 0, n: 16000 }, sine(16000));
    r.stop(4000);
    const f = playbackFile(tmp, s.id, "me")!;
    expect(path.basename(f)).toBe("me.joined.opus");
    expect(decodeOggOpusTo48k(fs.readFileSync(f)).length).toBe(4 * 48000);
    const mtime = fs.statSync(f).mtimeMs;
    expect(playbackFile(tmp, s.id, "me")).toBe(f);
    expect(fs.statSync(f).mtimeMs).toBe(mtime); // reused, not joined again
    expect(fs.readdirSync(s.dir).filter((x) => x.endsWith(".tmp"))).toEqual([]);
  });
});
