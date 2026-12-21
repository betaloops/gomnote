import { describe, expect, it } from "vitest";
import { planLive, type LivePlanOptions } from "../../src/domain/live/plan.js";
import { LatencyValve } from "../../src/domain/live/valve.js";
import { buildChunks, type Chunk } from "../../src/domain/vad/chunker.js";
import { probsToRegions } from "../../src/domain/vad/regions.js";

const frameSec = 0.032;
const o: LivePlanOptions = {
  vad: { threshold: 0.5, redemptionMs: 600, minSpeechMs: 250, speechPadMs: 150 },
  chunk: { targetSec: 25, maxSec: 30, forceCutOverlapSec: 1, maxInnerGapSec: 1 },
  flushSilenceSec: 8,
};
/** Probabilities from [speech?, seconds] runs. */
const probs = (...runs: [boolean, number][]) =>
  runs.flatMap(([sp, sec]) => Array<number>(Math.round(sec / frameSec)).fill(sp ? 0.9 : 0.05));
const span = (c: Chunk) => [c.pieces[0]!.srcStart, c.pieces[c.pieces.length - 1]!.srcEnd];

describe("planLive", () => {
  it("waits while the speaker is still talking and the chunk is not full", () => {
    const p = probs([true, 20], [false, 1], [true, 3], [false, 0.3]);
    expect(planLive(p, frameSec, 0, o)).toEqual({ chunks: [], committedSec: 0 });
  });

  it("sends every chunk but the last; the next plan starts after it", () => {
    const p = probs([true, 20], [false, 1], [true, 10], [false, 1], [true, 3], [false, 0.3]);
    const r = planLive(p, frameSec, 0, o);
    expect(r.chunks).toHaveLength(1);
    expect(span(r.chunks[0]!)[1]).toBeCloseTo(20.15, 1);
    expect(r.committedSec).toBeCloseTo(20.15, 1);
  });

  it("flushes a short chunk after flushSilenceSec of silence", () => {
    expect(planLive(probs([true, 5], [false, 5]), frameSec, 0, o).chunks).toHaveLength(0);
    const r = planLive(probs([true, 5], [false, 9]), frameSec, 0, o);
    expect(r.chunks).toHaveLength(1);
  });

  it("silence only: commits forward so little audio is kept", () => {
    const r = planLive(probs([false, 60]), frameSec, 0, o);
    expect(r.chunks).toHaveLength(0);
    expect(r.committedSec).toBeGreaterThan(55);
  });

  it("force-cuts a long open utterance into chunks of at most maxSec", () => {
    const p = probs([true, 70]);
    const r = planLive(p, frameSec, 0, o);
    expect(r.chunks.length).toBeGreaterThanOrEqual(1);
    for (const c of r.chunks) expect(c.dstDuration).toBeLessThanOrEqual(30);
    expect(r.committedSec).toBeLessThan(70);
  });

  it("planning as audio arrives gives the same chunks as batch chunking", () => {
    // pseudo-random talk/pause pattern, ~6 min
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const runs: [boolean, number][] = [];
    for (let i = 0; i < 60; i++) runs.push([true, 1 + rnd() * 6], [false, 0.7 + rnd() * 3]);
    const all = probs(...runs);
    const noFlush = { ...o, flushSilenceSec: 1e9 };

    const live: Chunk[] = [];
    let committed = 0;
    const step = Math.round(2 / frameSec); // every 2 s
    for (let n = step; n <= all.length; n += step) {
      const r = planLive(all.slice(0, n), frameSec, committed, noFlush);
      live.push(...r.chunks);
      committed = r.committedSec;
    }
    const batch = buildChunks(probsToRegions(all, frameSec, o.vad, all.length * frameSec), all, frameSec, o.chunk);
    const cmp = (c: Chunk) => span(c).map((x) => x.toFixed(2));
    expect(live.length).toBeGreaterThan(5);
    expect(live.map(cmp)).toEqual(batch.slice(0, live.length).map(cmp));
  });
});

describe("LatencyValve", () => {
  const MIN = 60_000;
  it("degrades only on two consecutive samples over 3 min that are still growing", () => {
    const v = new LatencyValve();
    expect(v.sample(50_000, 0)).toBe(false);
    expect(v.sample(4 * MIN, 1)).toBe(false); // one sample over: not yet
    expect(v.sample(3.5 * MIN, 2)).toBe(false); // over, but shrinking
    expect(v.sample(3.8 * MIN, 3)).toBe(true); // over and growing
    expect(v.mode).toBe("degraded");
  });

  it("recovers after 10 incident-free minutes; an incident restarts the timer", () => {
    const v = new LatencyValve();
    v.degrade(0);
    expect(v.tick(9 * MIN)).toBe(false);
    v.incident(9 * MIN);
    expect(v.tick(15 * MIN)).toBe(false);
    expect(v.recoversInMs(15 * MIN)).toBe(4 * MIN);
    expect(v.tick(19 * MIN)).toBe(true);
    expect(v.mode).toBe("near-live");
    // fresh start: the old samples do not count
    expect(v.sample(4 * MIN, 19 * MIN + 1)).toBe(false);
  });
});
