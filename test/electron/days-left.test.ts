/** The countdown in the plan's tag (renderer/app/days-left.ts). Times are local: it counts days on this computer's calendar. */
import { describe, expect, it } from "vitest";
import { daysLeft } from "../../src/electron/renderer/app/days-left.js";

const at = (day: number, hour = 0, min = 0) => new Date(2027, 0, day, hour, min).getTime();
const until = (t: number) => new Date(t).toISOString();

describe("daysLeft", () => {
  it("counts the last three days, today included", () => {
    const end = until(at(10)); // midnight: the 9th is the last day
    expect([5, 6, 7, 8, 9].map((d) => daysLeft(end, at(d, 15)))).toEqual([null, null, 3, 2, 1]);
  });
  it("changes at midnight, not at the hour of the end", () => {
    const end = until(at(9, 12));
    expect(daysLeft(end, at(7, 23, 59))).toBe(3);
    expect(daysLeft(end, at(8, 0, 1))).toBe(2);
    expect(daysLeft(end, at(9, 11, 59))).toBe(1);
  });
  it("nothing to count once it has ended, or without an end", () => {
    expect(daysLeft(until(at(10)), at(10))).toBeNull();
    expect(daysLeft(null, at(9))).toBeNull();
  });
});
