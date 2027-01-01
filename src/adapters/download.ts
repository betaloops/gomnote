/** Download one large file with a known size and SHA-256: resumed after an interruption, under its real name only once verified. */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { HttpError } from "../core/errors.js";
import { t } from "../core/i18n/index.js";
import { replaceFile } from "./storage/replace.js";

export interface RemoteFile {
  /** Shown in errors. */
  name: string;
  url: string;
  sha256: string;
  bytes: number;
}

/** Disk space left on top of a download, so the computer is not filled to the last byte. */
export const DISK_MARGIN = 500 * 1024 * 1024;

export interface DownloadOptions {
  log?: (m: string) => void;
  /** Bytes on disk so far (resumed part included) of `total`. Called per network chunk. */
  onProgress?: (done: number, total: number) => void;
  /** Abort keeps `<file>.part`: the next download resumes it. */
  signal?: AbortSignal;
  fetch?: typeof fetch;
  /** Free bytes on the volume. Default: statfs. */
  freeBytes?: (dir: string) => number;
}

/** `dir` may not exist yet: the nearest folder above it that does, on the same volume. */
export function existingAncestor(dir: string): string {
  let d = path.resolve(dir);
  while (!fs.existsSync(d) && path.dirname(d) !== d) d = path.dirname(d);
  return d;
}

export function freeDiskBytes(dir: string): number {
  const s = fs.statfsSync(dir);
  return s.bavail * s.bsize;
}

const gb = (b: number) => `${(b / 1e9).toFixed(1)} GB`;

async function sha256File(p: string, hash = crypto.createHash("sha256")): Promise<crypto.Hash> {
  for await (const chunk of fs.createReadStream(p)) hash.update(chunk as Buffer);
  return hash;
}

/**
 * Download `f` to `dest` and verify it, hashing while it streams (no second pass over gigabytes). A `.part` left by an
 * interrupted download is resumed with an HTTP Range request; a server that ignores Range sends the whole file again.
 * The file appears under its real name only once verified, so "the file exists" means "the file is usable".
 */
export async function downloadFile(f: RemoteFile, dest: string, o: DownloadOptions = {}): Promise<void> {
  const log = o.log ?? console.error;
  const dir = path.dirname(dest);
  fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(dest) && (await sha256File(dest)).digest("hex") === f.sha256) {
    log(`${f.name}: already present and verified.`);
    return;
  }
  const tmp = `${dest}.part`;
  let have = fs.existsSync(tmp) ? fs.statSync(tmp).size : 0;
  if (have >= f.bytes) {
    fs.rmSync(tmp, { force: true }); // complete but never verified (or larger): start over
    have = 0;
  }
  const free = (o.freeBytes ?? freeDiskBytes)(dir);
  if (f.bytes - have + DISK_MARGIN > free) {
    throw new Error(
      t("Not enough disk space for {model}: it needs {need} more and {free} is free.", {
        model: f.name,
        need: gb(f.bytes - have + DISK_MARGIN),
        free: gb(free),
      }),
    );
  }
  log(`${f.name}: downloading ${(f.bytes / 1e9).toFixed(2)} GB from ${f.url}${have ? ` (resuming at ${gb(have)})` : ""}`);
  const res = await (o.fetch ?? fetch)(f.url, { headers: have ? { Range: `bytes=${have}-` } : {}, signal: o.signal });
  if (!res.ok || !res.body) throw new HttpError(res.status, t("Download failed: HTTP {status}", { status: res.status }));
  if (have && res.status !== 206) have = 0; // Range ignored: the body is the whole file
  const hash = have ? await sha256File(tmp) : crypto.createHash("sha256");
  let done = have;
  o.onProgress?.(done, f.bytes);
  const count = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      hash.update(chunk);
      done += chunk.length;
      o.onProgress?.(done, f.bytes);
      cb(null, chunk);
    },
  });
  await pipeline(
    Readable.fromWeb(res.body as import("node:stream/web").ReadableStream),
    count,
    fs.createWriteStream(tmp, { flags: have ? "a" : "w" }),
    { signal: o.signal },
  );
  if (hash.digest("hex") !== f.sha256) {
    fs.rmSync(tmp, { force: true });
    throw new Error(t("{model}: the downloaded file is damaged (SHA-256 mismatch). Try again.", { model: f.name }));
  }
  replaceFile(tmp, dest);
  log(`${f.name}: verified → ${dest}`);
}
