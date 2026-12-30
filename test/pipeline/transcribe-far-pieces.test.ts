/**
 * What near-live left over is scattered over the meeting. An engine without word times must not get two far-apart pieces
 * in one chunk: its segment cannot be split, so the later words land at the earlier moment (seen: 33:08 → 06:56).
 */
import { describe, expect, it, vi } from "vitest";
import type { AsrEngine } from "../../src/core/asr.js";
import { defaultConfig } from "../../src/core/config.js";
import { transcribeTrack } from "../../src/pipeline/transcribe.js";

vi.mock("../../src/adapters/vad/silero.js", () => ({
  runVad: async () => ({
    regions: [
      { start: 10, end: 14 },
      { start: 100, end: 103 },
    ],
    probs: new Float32Array(4000).fill(0.9),
    frameSec: 0.032,
  }),
}));

async function run(wordTimes: boolean | undefined) {
  let sent = 0;
  const engine: AsrEngine = {
    label: "fake",
    wordTimes,
    start: async () => {},
    stop: async () => {},
    transcribe: async (wav) => {
      sent++;
      return [{ start: 0, end: (wav.length - 44) / 32000, text: ` câu số ${sent}` }];
    },
  };
  const cfg = defaultConfig();
  const pcm = { samples: new Float32Array(16000 * 110), sampleRate: 16000 as const };
  const r = await transcribeTrack("me", pcm, engine, { vadModel: "", vad: cfg.vad, chunk: cfg.chunk, prompt: "" }, () => {});
  return r.segments.map((s) => [Math.round(s.start), Math.round(s.end)]);
}

describe("far-apart speech and engines without word times", () => {
  it("each piece keeps its own time", async () => {
    expect(await run(undefined)).toEqual([
      [10, 14],
      [100, 103],
    ]);
  });

  it("with word times the pieces still share a chunk (splitAtGaps takes them apart)", async () => {
    expect(await run(true)).toEqual([[10, 103]]);
  });
});
