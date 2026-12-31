/** Taking the speakers out of the mic (src/adapters/echo/cancel.ts) with a net that changes nothing: the model files are not here. */
import { describe, expect, it } from "vitest";
import { cancelEcho } from "../../src/adapters/echo/cancel.js";
import type { EchoNet } from "../../src/adapters/echo/dtln.js";
import { defaultConfig } from "../../src/core/config.js";
import type { Pcm } from "../../src/core/types.js";
import { meanPower, toDb } from "../../src/domain/echo/spans.js";
import { burst, rng, room, SR, sum } from "../helpers/echo.js";

const cfg = defaultConfig();
cfg.paths.modelsDir = "/nowhere";
const pcm = (samples: Float32Array): Pcm => ({ samples, sampleRate: 16000 });
function net() {
  const n = { released: 0, sec: 0 };
  const make = async (): Promise<EchoNet> => ({
    clean: async (mic) => {
      n.sec += mic.length / SR;
      return mic.slice();
    },
    release: async () => void n.released++,
  });
  return { n, make };
}
const db = (x: Float32Array, a: number, b: number) => toDb(meanPower(x, { start: a * SR, end: b * SR }));

describe("cancelEcho", { timeout: 20_000 }, () => {
  // Headphones off in the second minute only.
  const far = burst(rng(1), 150);
  far.fill(0, 100 * SR, 110 * SR);
  const me = burst(rng(2), 150);
  me.fill(0, 62 * SR, 98 * SR);
  const echo = room(far, 2200, 0.5);
  echo.fill(0, 0, 60 * SR);
  echo.fill(0, 120 * SR);

  it("cleans the minutes with echo and leaves the others as recorded", async () => {
    const { n, make } = net();
    const mic = sum(echo, me);
    const before = mic.slice();
    const steps: [number, number][] = [];
    const r = await cancelEcho(cfg, pcm(mic), pcm(far), { net: make, onProgress: (d, t) => steps.push([d, t]) });
    expect(r!.sec).toBe(60);
    expect(steps).toEqual([
      [0, 1],
      [1, 1],
    ]);
    const out = r!.pcm.samples;
    expect(out.length).toBe(mic.length);
    expect(mic).toEqual(before); // the recording itself is not changed
    expect(out.subarray(0, 60 * SR)).toEqual(mic.subarray(0, 60 * SR));
    expect(out.subarray(120 * SR)).toEqual(mic.subarray(120 * SR));
    expect(db(out, 65, 95)).toBeLessThan(db(mic, 65, 95) - 30);
    // The computer is silent from 100 to 110: the user as recorded.
    expect(out.subarray(102 * SR, 109 * SR)).toEqual(mic.subarray(102 * SR, 109 * SR));
    expect(n.released).toBe(1);
    expect(n.sec).toBeLessThan(62); // silence of the computer costs nothing
  });

  it("with headphones there is nothing to do, and the model is not even looked for", async () => {
    expect(await cancelEcho(cfg, pcm(me), pcm(far))).toBeNull();
    expect(await cancelEcho(cfg, pcm(me), pcm(new Float32Array(me.length)))).toBeNull();
  });

  it("a minute with a few words goes with its neighbour", async () => {
    const few = burst(rng(3), 180);
    few.fill(0, 62 * SR, 180 * SR);
    few.set(burst(rng(4), 2), 90 * SR);
    const quiet = new Float32Array(few.length);
    expect((await cancelEcho(cfg, pcm(room(few, 2200, 0.5)), pcm(few), { net: net().make }))!.sec).toBe(120);
    expect(await cancelEcho(cfg, pcm(sum(quiet, burst(rng(5), 180))), pcm(few))).toBeNull();
  });

  it("leaves an echo under the noise of the mic, takes the same one out of a quiet room", async () => {
    const played = far.subarray(0, 20 * SR);
    const faint = room(played, 2200, 0.01);
    const hiss = rng(6);
    const noisy = Float32Array.from(faint, (x) => x + hiss() * 0.02);
    expect(await cancelEcho(cfg, pcm(noisy), pcm(played), { net: net().make })).toBeNull();
    expect(await cancelEcho(cfg, pcm(faint), pcm(played), { net: net().make })).not.toBeNull();
  });

  it("echo without the model files is an error", async () => {
    await expect(cancelEcho(cfg, pcm(sum(echo, me)), pcm(far))).rejects.toThrow(/dtln-aec-1.*not downloaded/);
  });
});
