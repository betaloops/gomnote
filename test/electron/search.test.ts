/** Search in the app window (renderer/app/search.ts): Vietnamese with and without marks, positions in the original text. */
import { describe, expect, it } from "vitest";
import { findAll, fold } from "../../src/electron/renderer/app/search.js";

const hits = (text: string, q: string) => findAll(text, q).map(([a, b]) => text.slice(a, b));

describe("search", () => {
  it("fold: no marks, đ as d, lower case", () => {
    expect(fold("Đỗ Thảo Lê, KPI")).toBe("do thao le, kpi");
  });

  it("a query without marks finds every marking, in the text as written", () => {
    expect(hits("Gặp khách, deadline gấp quá, có gap", "gap")).toEqual(["Gặp", "gấp", "gap"]);
    expect(hits("Đường dẫn của DỰ ÁN", "du an")).toEqual(["DỰ ÁN"]);
    expect(findAll("Đường dẫn", "dan")).toEqual([[6, 9]]);
  });

  it("a query with marks finds only those marks", () => {
    expect(hits("Gặp khách, deadline gấp quá, có gap", "gặp")).toEqual(["Gặp"]);
    expect(hits("đi và di", "đi")).toEqual(["đi"]);
  });

  it("decomposed text (NFD) matches too, marks kept with their letter", () => {
    const text = "họp gặp khách".normalize("NFD");
    expect(hits(text, "gap")).toEqual(["gặp".normalize("NFD")]);
    expect(hits(text, "gặp")).toEqual(["gặp".normalize("NFD")]);
  });

  it("nothing for an empty or absent query", () => {
    expect(findAll("abc", "  ")).toEqual([]);
    expect(findAll("abc", "x")).toEqual([]);
  });
});
