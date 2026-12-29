/**
 * The transcript made while recording, read back from live.jsonl with the same term fixes the window showed (tầng 3):
 * for a meeting that was stopped and has no notes yet, and for the part before the break when it is continued.
 */
import type { Config } from "../core/config.js";
import type { Segment } from "../core/types.js";
import { readLive } from "../pipeline/live/store.js";
import { LiveTerms } from "../pipeline/live/terms.js";

/** In time order; empty when there is none, or it cannot be read. */
export function liveTranscript(cfg: Config, dir: string, log: (m: string) => void = () => {}): Segment[] {
  try {
    const segs = Object.values(readLive(dir).tracks).flatMap((t) => t.segments);
    if (!segs.length) return [];
    const { lexicon } = new LiveTerms(cfg, dir);
    return (lexicon ? lexicon.apply(segs).segments : segs).sort((a, b) => a.start - b.start);
  } catch (e) {
    log(`live transcript of ${dir}: ${(e as Error).message}`);
    return [];
  }
}
