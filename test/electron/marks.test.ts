/** Bold and italic: the window's reading and writing of `**` and `*` (renderer/app/marks.ts), and that src/domain reads the same. */
import { describe, expect, it } from "vitest";
import { marksHtml as domainHtml, plainMarks } from "../../src/domain/output/marks.js";
import { between, fromRuns, marksHtml, plain, replaced, type Run, tidy, toRuns } from "../../src/electron/renderer/app/marks.js";

const r = (s: string, m = ""): Run => ({ s, b: m.includes("b"), i: m.includes("i") });

describe("bold and italic", () => {
  it("reads and writes them", () => {
    const cases: [string, Run[]][] = [
      ["Chốt **50 triệu** nhé", [r("Chốt "), r("50 triệu", "b"), r(" nhé")]],
      ["*tạm* thôi", [r("tạm", "i"), r(" thôi")]],
      ["***gấp***", [r("gấp", "bi")]],
      ["**a *b***", [r("a ", "b"), r("b", "bi")]],
      ["***a* b**", [r("a", "bi"), r(" b", "b")]],
      ["**a** và **b**", [r("a", "b"), r(" và "), r("b", "b")]],
      ["báo**giá**", [r("báo"), r("giá", "b")]],
    ];
    for (const [md, runs] of cases) {
      expect(toRuns(md), md).toEqual(runs);
      expect(fromRuns(runs), md).toBe(md);
    }
  });

  it("notes typed before there was bold keep their stars", () => {
    for (const s of ["2*3*4 = 24", "* gọi khách", "* a * b", "5 * 3", "****", "**", "a*b", "*", "giá ** chưa chốt", "f(*x, *y)"]) {
      expect(toRuns(s), s).toEqual([r(s)]);
      expect(tidy(s), s).toBe(s);
      expect(plainMarks(s), s).toBe(s);
    }
  });

  it("spaces selected with the words stay outside the marks", () => {
    expect(fromRuns([r("a"), r(" b ", "b"), r("c")])).toBe("a **b** c");
    expect(fromRuns([r("a "), r(" ", "i"), r("c")])).toBe("a  c");
  });

  it("what markdown cannot say goes to the whole word", () => {
    expect(fromRuns([r("bá"), r("o", "i"), r(" giá")])).toBe("*báo* giá");
  });

  it("any marks on any words come back as they were, or on whole words", () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
    const bits = ["giá", " ", "báo", ", ", "50", "(", ")", "x", " - ", "."];
    for (let k = 0; k < 4000; k++) {
      const runs = Array.from({ length: 1 + rnd(6) }, () => r(bits[rnd(bits.length)]!, ["", "", "b", "i", "bi"][rnd(5)]));
      const md = fromRuns(runs);
      expect(plain(toRuns(md)), JSON.stringify(runs)).toBe(plain(runs));
      expect(tidy(md), md).toBe(md);
      expect(plainMarks(md), md).toBe(plain(runs));
      expect(domainHtml(md)).toBe(marksHtml(md));
      // Every marked letter is still marked.
      const at = (x: Run[]) => x.flatMap((y) => [...y.s].map((c) => ({ c, b: y.b, i: y.i })));
      const [was, now] = [at(runs), at(toRuns(md))];
      for (const [j, c] of was.entries()) if (c.c.trim()) expect([now[j]!.b || !c.b, now[j]!.i || !c.i], md).toEqual([true, true]);
    }
  });

  it("cuts and pastes with the marks", () => {
    const text = "một **hai ba** bốn\n*năm* sáu";
    expect(between(text, { line: 0, col: 8 }, { line: 1, col: 2 })).toBe("**ba** bốn\n*nă*");
    expect(replaced(text, { line: 0, col: 6 }, { line: 1, col: 3 }, "X\r\n**Y**")).toEqual({
      text: "một **ha**X\n**Y** sáu",
      at: { line: 1, col: 1 },
    });
    expect(replaced("ab", { line: 0, col: 1 }, { line: 0, col: 1 }, "-")).toEqual({ text: "a-b", at: { line: 0, col: 2 } });
    expect(replaced("", { line: 0, col: 0 }, { line: 0, col: 0 }, "a\n")).toEqual({ text: "a\n", at: { line: 1, col: 0 } });
  });

  it("the window and src/ read any stars alike", () => {
    let seed = 11;
    const rnd = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
    for (let k = 0; k < 4000; k++) {
      const s = Array.from({ length: 1 + rnd(14) }, () => ["*", "*", "*", "a", "ệ", " ", ",", "2"][rnd(8)]).join("");
      expect(domainHtml(s), s).toBe(marksHtml(s));
      expect(plainMarks(s), s).toBe(plain(toRuns(s)));
    }
  });
});
