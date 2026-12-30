/** What a timestamp's peek shows (renderer/app/passage.ts). */
import { describe, expect, it } from "vitest";
import { passageAt } from "../../src/electron/renderer/app/passage.js";

const long = "Phần backend còn chậm khoảng ba ngày so với kế hoạch, do API thanh toán bên đối tác chưa ổn định.";
const segs = (texts: string[]) => texts.map((text, i) => ({ id: `s${i}`, start: i * 10, text }));
const ids = (p: ReturnType<typeof passageAt<{ id: string; start: number; text: string }>>) => p?.segs.map((s) => s.id);

describe("passageAt", () => {
  it("the paragraph at the timestamp, two before and two after", () => {
    const p = passageAt(segs(Array(9).fill(long)), 45);
    expect(p?.at.id).toBe("s4");
    expect(ids(p)).toEqual(["s2", "s3", "s4", "s5", "s6"]);
  });

  it("a third one on a side whose two say little", () => {
    const p = passageAt(segs([long, long, "Dạ.", "Ừ.", long, long, long, long]), 40);
    expect(ids(p)).toEqual(["s1", "s2", "s3", "s4", "s5", "s6"]);
  });

  it("a timestamp has lost its fraction: it still finds its own paragraph", () => {
    const all = [0.4, 10.1, 12.5, 12.95, 14, 21.99].map((start, i) => ({ id: `s${i}`, start, text: long }));
    const at = (sec: number) => passageAt(all, sec)?.at.id;
    expect([0, 10, 14, 21].map(at)).toEqual(["s0", "s1", "s4", "s5"]);
    expect(at(12)).toBe("s3"); // two in one second: the later one
    expect(at(13)).toBe("s3");
    expect(at(20)).toBe("s4");
  });

  it("at the ends, and past them", () => {
    const all = segs(Array(6).fill(long));
    expect(ids(passageAt(all, 0))).toEqual(["s0", "s1", "s2"]);
    expect(ids(passageAt(all, 999))).toEqual(["s3", "s4", "s5"]);
    expect(passageAt([{ start: 5, text: "a" }], 0)?.at.start).toBe(5);
    expect(passageAt([], 3)).toBeNull();
  });
});
