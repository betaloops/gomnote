import { describe, expect, it } from "vitest";
import { nextPart, partOffsetMs } from "../../src/domain/recorder/parts.js";

const T = 1_700_000_000_000;
const MIN = 60_000;

describe("recording parts", () => {
  const first = { n: 0, startEpochMs: T, endEpochMs: T + 40 * MIN };

  it("a new meeting starts at 0", () => {
    expect(nextPart([], T, false)).toEqual({ n: 0, startEpochMs: T });
  });

  it("after a crash the meeting went on: the gap counts, no offset is written", () => {
    const p = nextPart([first], T + 45 * MIN, false);
    expect(p).toEqual({ n: 1, startEpochMs: T + 45 * MIN });
    expect(partOffsetMs([first, p], 1)).toBe(45 * MIN);
  });

  it("after a stop the break is left out, also of what is recorded later", () => {
    const lunch = nextPart([first], T + 130 * MIN, true);
    expect(lunch).toMatchObject({ n: 1, offsetMs: 40 * MIN });
    // Then a crash 10 minutes in, continued 5 minutes later.
    const parts = [first, lunch];
    const crash = nextPart(parts, T + 145 * MIN, false);
    expect(partOffsetMs([...parts, crash], 2)).toBe(55 * MIN);
  });
});
