import { defaultConfig } from "../../src/core/config.js";
import { describe, expect, it } from "vitest";
import { buildChunks, mapTime, renderChunk, type ChunkOptions } from "../../src/domain/vad/chunker.js";
import { probsToRegions } from "../../src/domain/vad/regions.js";

const opt: ChunkOptions = { targetSec: 25, maxSec: 30, forceCutOverlapSec: 1, maxInnerGapSec: 1 };
const frameSec = 0.032;
const flat = (sec: number, p = 0.9) => new Float32Array(Math.ceil(sec / frameSec)).fill(p);

describe("chunker", () => {
  it("never exceeds maxSec and closes on VAD boundaries", () => {
    const regions = Array.from({ length: 20 }, (_, i) => ({ start: i * 6, end: i * 6 + 5 }));
    const chunks = buildChunks(regions, flat(130), frameSec, opt);
    for (const c of chunks) expect(c.dstDuration).toBeLessThanOrEqual(opt.maxSec + 1e-9);
    // every source region boundary is a piece boundary (no cut inside a region)
    const starts = chunks.flatMap((c) => c.pieces.map((p) => p.srcStart));
    for (const s of starts) expect(regions.some((r) => r.start === s)).toBe(true);
  });

  it("collapses long silences and maps times back", () => {
    const regions = [
      { start: 0, end: 5 },
      { start: 60, end: 70 }, // 55 s silence → collapsed to 1 s
    ];
    const [c] = buildChunks(regions, flat(70), frameSec, opt);
    expect(c!.pieces).toHaveLength(2);
    expect(c!.dstDuration).toBeCloseTo(16);
    expect(mapTime(c!, 2)).toBeCloseTo(2);
    expect(mapTime(c!, 7)).toBeCloseTo(61); // 1 s into second piece
    expect(mapTime(c!, 5.5)).toBeCloseTo(60); // inside the inserted gap → snaps forward
  });

  it("maxJoinGapSec: a longer silence ends the chunk, a shorter one is still collapsed", () => {
    const regions = [
      { start: 0, end: 5 },
      { start: 11, end: 15 }, // 6 s
      { start: 60, end: 70 }, // 45 s
    ];
    const chunks = buildChunks(regions, flat(70), frameSec, { ...opt, maxJoinGapSec: 8 });
    expect(chunks.map((c) => c.pieces.map((p) => p.srcStart))).toEqual([[0, 11], [60]]);
    expect(chunks.map((c) => c.index)).toEqual([0, 1]);
  });

  it("keeps short real gaps as audio", () => {
    const [c] = buildChunks(
      [
        { start: 0, end: 5 },
        { start: 5.5, end: 8 },
      ],
      flat(8),
      frameSec,
      opt,
    );
    expect(c!.pieces).toHaveLength(1);
    expect(c!.pieces[0]!.srcEnd).toBe(8);
  });

  it("force-cuts a monologue longer than maxSec at the lowest-probability frame, with overlap", () => {
    const probs = flat(70);
    const dip = Math.round(27 / frameSec);
    probs[dip] = 0.05;
    const chunks = buildChunks([{ start: 0, end: 70 }], probs, frameSec, opt);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    expect(chunks[0]!.dstDuration).toBeLessThanOrEqual(30);
    expect(chunks[1]!.overlapPrevSec).toBe(1);
    const cut = dip * frameSec;
    expect(chunks[0]!.pieces[0]!.srcEnd).toBeCloseTo(cut + 0.5, 3);
    expect(chunks[1]!.pieces[0]!.srcStart).toBeCloseTo(cut - 0.5, 3);
  });

  it("renders collapsed gaps as zeros", () => {
    const sr = 100;
    const src = new Float32Array(1000).fill(1);
    const [c] = buildChunks(
      [
        { start: 0, end: 1 },
        { start: 5, end: 6 },
      ],
      flat(6),
      frameSec,
      opt,
    );
    const out = renderChunk(src, c!, sr);
    expect(out.length).toBe(300);
    expect(out[50]).toBe(1);
    expect(out[150]).toBe(0);
    expect(out[250]).toBe(1);
  });
});

describe("VAD regions", () => {
  const vopt = { threshold: 0.5, redemptionMs: 300, minSpeechMs: 250, speechPadMs: 0 };
  it("merges short silences, drops blips", () => {
    const p = [...Array(20).fill(0.9), ...Array(5).fill(0.1), ...Array(20).fill(0.9), ...Array(30).fill(0.1), 0.9, 0.9];
    const r = probsToRegions(p, frameSec, vopt, p.length * frameSec);
    expect(r).toHaveLength(1); // 5-frame (160 ms) dip merged; 2-frame blip at the end dropped
    expect(r[0]!.start).toBe(0);
  });
  it("redemption: a pause shorter than redemptionMs does not close the region", () => {
    // 13 frames ≈ 416 ms pause between two utterances
    const p = [...Array(20).fill(0.9), ...Array(13).fill(0.1), ...Array(20).fill(0.9), ...Array(40).fill(0.1)];
    expect(probsToRegions(p, frameSec, { ...vopt, redemptionMs: 300 }, p.length * frameSec)).toHaveLength(2);
    expect(probsToRegions(p, frameSec, { ...vopt, redemptionMs: 600 }, p.length * frameSec)).toHaveLength(1);
  });
  it("default config waits 600 ms", () => {
    expect(defaultConfig().vad.redemptionMs).toBe(600);
  });
});
