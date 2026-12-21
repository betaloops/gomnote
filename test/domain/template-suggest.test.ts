/** Suggesting a summary template for a recurring meeting (src/domain/summarize/template-suggest.ts). Local time. */
import { describe, expect, it } from "vitest";
import { recurringTemplate } from "../../src/domain/summarize/template-suggest.js";
import { checkTemplate } from "../../src/domain/lang/meeting-context.js";

/** Local time: 2026-12-14 is a Monday. */
const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m).getTime();

describe("recurringTemplate", () => {
  const now = at(14, 9, 5); // Monday 9:05

  it("same weekday and time in the last weeks: that meeting's template", () => {
    expect(recurringTemplate(now, [{ startMs: at(7, 9, 0), template: "weekly" }])).toBe("weekly");
    expect(recurringTemplate(now, [{ startMs: at(7, 9, 50), template: "weekly" }])).toBe("weekly"); // 45 min off
    expect(recurringTemplate(now, [{ startMs: at(7, 10, 0), template: "weekly" }])).toBeNull(); // 55 min off
    expect(recurringTemplate(now, [{ startMs: at(8, 9, 0), template: "weekly" }])).toBeNull(); // Tuesday, once
  });

  it("not too old, not general, not a meeting without a choice", () => {
    const nineWeeks = now - 9 * 7 * 86_400_000;
    expect(recurringTemplate(now, [{ startMs: nineWeeks, template: "weekly" }])).toBeNull();
    expect(recurringTemplate(now, [{ startMs: at(7, 9), template: "general" }])).toBeNull();
    expect(recurringTemplate(now, [{ startMs: at(7, 9), template: null }])).toBeNull();
  });

  it("the same time on 3 different days in two weeks: a daily meeting, any weekday", () => {
    const past = [
      { startMs: at(9, 9, 30), template: "daily" },
      { startMs: at(10, 9, 20), template: "daily" },
      { startMs: at(11, 9, 0), template: "daily" },
    ];
    expect(recurringTemplate(now, past)).toBe("daily");
    expect(recurringTemplate(now, past.slice(0, 2))).toBeNull();
  });

  it("the most chosen wins, the latest on a tie", () => {
    const past = [
      { startMs: at(7, 9), template: "weekly" },
      { startMs: at(0, 9), template: "x" }, // day 0 of December = Nov 30, a Monday
      { startMs: at(-7, 9), template: "weekly" }, // Nov 23, a Monday
    ];
    expect(recurringTemplate(now, past)).toBe("weekly");
    expect(
      recurringTemplate(now, [
        { startMs: at(0, 9), template: "a" },
        { startMs: at(7, 9), template: "b" },
      ]),
    ).toBe("b");
  });
});

describe("checkTemplate (the context guess's pick)", () => {
  const list = [{ id: "daily", name: "Daily", hint: "" }];
  it("only a listed id, only when the model is sure", () => {
    expect(checkTemplate(" daily ", true, list)).toBe("daily");
    expect(checkTemplate("daily", false, list)).toBeNull();
    expect(checkTemplate("weekly", true, list)).toBeNull();
    expect(checkTemplate("", true, list)).toBeNull();
    expect(checkTemplate("general", true, [...list, { id: "general", name: "", hint: "" }])).toBeNull();
  });
});
