/**
 * `join`: stitch crash-restart parts (me.opus, me.1.opus, …) into one file per
 * track, at the packet level (no re-encode). The gap between parts (time the
 * app was down) is filled with silence so file time stays meeting time.
 *
 * Part start times come from each file's OpusTags (<PREFIX>_START_MS), so this
 * works even if session.json is lost.
 */
import fs from "node:fs";
import path from "node:path";
import { replaceFile } from "../storage/replace.js";
import OpusScript from "opusscript";
import { oggPackets, parseOpusHead } from "../audio/ogg.js";
import { opusPacketSamples48, parseOpusTags } from "../audio/ogg-mux.js";
import { FRAME, FRAME_48, OggOpusFile, PRE_SKIP, SAMPLE_RATE, TAG } from "./opus-writer.js";
import type { RecorderTrack } from "../../core/recorder.js";
import { partFile, readSession } from "../storage/sessions.js";
import type { Track } from "../../core/types.js";

export interface PartFile {
  file: string;
  n: number;
  startEpochMs: number;
  preSkip: number;
  packets: { data: Buffer; samples48: number }[];
  /** Playable length at 48 kHz (granule of the last complete page minus pre-skip). */
  length48: number;
}

function readPart(file: string): PartFile {
  const it = oggPackets(fs.readFileSync(file));
  const head = it.next();
  if (head.done) throw new Error(`${file}: empty`);
  const { preSkip } = parseOpusHead(head.value.data);
  const tags = it.next();
  if (tags.done) throw new Error(`${file}: missing OpusTags`);
  const { comments } = parseOpusTags(tags.value.data);
  const start = Number(comments[TAG.start]);
  if (!Number.isFinite(start)) throw new Error(`${file}: no ${TAG.start} tag`);
  const packets: PartFile["packets"] = [];
  let total = 0;
  let lastGranule = -1n;
  for (const p of it) {
    const s = opusPacketSamples48(p.data);
    packets.push({ data: p.data, samples48: s });
    total += s;
    if (p.lastInPage && p.granule >= 0n) lastGranule = p.granule;
  }
  const end = lastGranule >= 0n ? Math.min(total, Number(lastGranule)) : total;
  return {
    file,
    n: Number(comments[TAG.part] ?? 0),
    startEpochMs: start,
    preSkip,
    packets,
    length48: Math.max(0, end - preSkip),
  };
}

/** Part numbers present on disk for a track, ascending. */
export function trackParts(dir: string, track: RecorderTrack): number[] {
  const re = new RegExp(`^${track}(?:\\.(\\d+))?\\.opus$`);
  const ns: number[] = [];
  for (const f of fs.readdirSync(dir)) {
    const m = re.exec(f);
    if (m) ns.push(m[1] ? Number(m[1]) : 0);
  }
  return ns.sort((a, b) => a - b);
}

function silencePacket(): Buffer {
  const enc = new OpusScript(SAMPLE_RATE, 1, OpusScript.Application.VOIP);
  try {
    return Buffer.from(enc.encode(Buffer.alloc(FRAME * 2), FRAME));
  } finally {
    enc.delete();
  }
}

/** Join part files (in time order) into `out`. */
export function joinParts(files: string[], out: string): { parts: number; gapsSec: number[] } {
  const parts = files.map(readPart).sort((a, b) => a.startEpochMs - b.startEpochMs);
  if (!parts.length) throw new Error("no parts to join");
  const base = parts[0]!.startEpochMs;
  const silence = silencePacket();
  const ogg = new OggOpusFile(out, {
    preSkip: PRE_SKIP,
    inputSampleRate: SAMPLE_RATE,
    tags: { [TAG.start]: String(base), [TAG.part]: "joined" },
    fsync: false,
  });
  // Audio position (48 kHz) excluding the output's own pre-skip.
  const pos = () => Number(ogg.position48) - PRE_SKIP;
  const gapsSec: number[] = [];
  let end = 0;
  for (const p of parts) {
    const offset = Math.round((p.startEpochMs - base) * 48);
    const gap = offset - pos();
    if (gap > 0) gapsSec.push(gap / 48000);
    while (offset - pos() >= FRAME_48 / 2) ogg.writePacket(silence, FRAME_48);
    // Overlap (should not happen): drop leading packets of this part.
    let skip = pos() - offset;
    let budget = p.length48 + p.preSkip;
    for (const pk of p.packets) {
      if (skip >= pk.samples48) {
        skip -= pk.samples48;
        budget -= pk.samples48;
        continue;
      }
      if (budget <= 0) break; // trailing encoder padding past the part's end
      ogg.writePacket(pk.data, pk.samples48);
      budget -= pk.samples48;
    }
    end = offset + p.length48;
  }
  ogg.close(BigInt(PRE_SKIP + end));
  return { parts: parts.length, gapsSec };
}

/**
 * Files to feed the pipeline for a session folder: me.opus / them.opus, or the
 * joined files when a crash left several parts.
 */
export function sessionTrackFiles(dir: string, log: (m: string) => void = () => {}): Record<RecorderTrack, string> {
  const out = {} as Record<RecorderTrack, string>;
  for (const track of ["me", "them"] as const) {
    const ns = trackParts(dir, track);
    if (!ns.length) throw new Error(`${dir}: no ${track}.opus`);
    out[track] = sessionAudioFile(dir, track)!;
    if (ns.length > 1) log(`join ${track}: ${ns.length} parts → ${path.basename(out[track])}`);
  }
  return out;
}

/**
 * The audio of one track of a session, in meeting time, for people (player, export): the source
 * file of an imported meeting ("mixed"), the one part, or the parts stitched like the pipeline
 * does (`<track>.joined.opus`). A joined file newer than every part is reused; a new one is
 * written through a temp file, so a reader (the player) never sees a half-written join.
 */
export function sessionAudioFile(dir: string, track: Track): string | null {
  // Without session.json (lost) the parts still say when they started (OpusTags): not an imported file.
  const source = fs.existsSync(path.join(dir, "session.json")) ? readSession(dir).source : undefined;
  if (source) return track === "mixed" && fs.existsSync(path.join(dir, source)) ? path.join(dir, source) : null;
  if (track === "mixed") return null;
  const parts = trackParts(dir, track).map((n) => partFile(dir, track, n));
  if (parts.length <= 1) return parts[0] ?? null;
  const joined = path.join(dir, `${track}.joined.opus`);
  const newest = Math.max(...parts.map((f) => fs.statSync(f).mtimeMs));
  if (fs.existsSync(joined) && fs.statSync(joined).mtimeMs >= newest) return joined;
  const tmp = path.join(dir, `.${track}.joined.${process.pid}.tmp`);
  joinParts(parts, tmp);
  replaceFile(tmp, joined);
  return joined;
}
