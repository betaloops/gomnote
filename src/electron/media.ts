/**
 * Serving a meeting's audio to the app window (transcript player), through a custom protocol
 * (main.ts). Chromium seeks in a media file with HTTP Range requests: without 206 answers an
 * Ogg file plays from the start only and its duration is unknown. Plain Node + web Response,
 * so it is unit-testable.
 */
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";

/** Scheme of the playback URLs: `<scheme>://local/<meeting id>/<track>`. Not the app's name (see app.ts). */
export const AUDIO_SCHEME = "meeting-audio";

const TYPES: Record<string, string> = {
  ".opus": "audio/ogg",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".m4a": "audio/mp4",
  ".mp4": "audio/mp4",
  ".aac": "audio/aac",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".flac": "audio/flac",
  ".webm": "audio/webm",
  ".caf": "audio/x-caf",
  ".aiff": "audio/aiff",
  ".aif": "audio/aiff",
};

export function audioType(file: string): string {
  return TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
}

/** `bytes=a-b` / `bytes=a-` / `bytes=-n` → inclusive [start, end], or null (whole file) / "bad" (416). */
export function parseRange(header: string | null, size: number): { start: number; end: number } | null | "bad" {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (!m[1] && !m[2])) return null; // multi-range or malformed: answer with the whole file
  let start: number;
  let end: number;
  if (!m[1]) {
    const n = Number(m[2]);
    if (n === 0) return "bad";
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  }
  if (start >= size || start > end) return "bad";
  return { start, end };
}

/** A file as a web Response, honouring a Range header (206 / 416). */
export function fileResponse(file: string, rangeHeader: string | null, type = audioType(file)): Response {
  const size = fs.statSync(file).size;
  const r = parseRange(rangeHeader, size);
  const headers: Record<string, string> = { "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": "no-store" };
  if (r === "bad") return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
  const { start, end } = r ?? { start: 0, end: size - 1 };
  const length = size ? end - start + 1 : 0;
  const body = length ? (Readable.toWeb(fs.createReadStream(file, { start, end })) as unknown as ReadableStream<Uint8Array>) : null;
  return new Response(body, {
    status: r ? 206 : 200,
    headers: { ...headers, "Content-Length": String(length), ...(r ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}) },
  });
}
