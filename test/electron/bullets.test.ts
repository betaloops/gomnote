/** Bullets in "My notes": what Tab and Shift+Tab make of the lines (renderer/app/bullets.ts). */
import { describe, expect, it } from "vitest";
import { bulletOf, depthOf, indentLines } from "../../src/electron/renderer/app/bullets.js";

const tab = (l: string[], from = 0, to = from) => indentLines(l, from, to, 1);
const back = (l: string[], from = 0, to = from) => indentLines(l, from, to, -1);

describe("bullets", () => {
  it("knows a bullet from text", () => {
    expect(["- a", "  - a", "* a", "\u2022\ta", "- "].map(bulletOf)).toEqual(["- ", "  - ", "* ", "\u2022\t", "- "]);
    expect(["-5 độ", "--- a", "**a** b", "a - b", "", "-"].map(bulletOf)).toEqual(["", "", "", "", "", ""]);
    expect(["a", "- a", "  - a", "\t- a", "    - a", `${" ".repeat(40)}- a`].map(depthOf)).toEqual([0, 0, 1, 1, 2, 4]);
  });

  it("Tab: plain \u2192 bullet \u2192 one level deeper; Shift+Tab: back", () => {
    expect(tab(["a"])).toEqual(["- a"]);
    expect(tab([""])).toEqual(["- "]);
    expect(tab(["x", "- a"], 1)).toEqual(["x", "  - a"]);
    expect(back(["x", "  - a"], 1)).toEqual(["x", "- a"]);
    expect(back(["- a"])).toEqual(["a"]);
    expect(back(["a"])).toBeNull();
    expect(tab(["x", "* **a**"], 1)).toEqual(["x", "  * **a**"]);
  });

  it("a bullet is at most one level below the line above it", () => {
    expect(tab(["- a"])).toBeNull();
    expect(tab(["- a", "  - b"], 1)).toBeNull();
    expect(tab(["- a", "  - b"], 0)).toBeNull(); // b stays with a
    expect(tab(["- a", "  - b", "  - c"], 2)).toEqual(["- a", "  - b", "    - c"]);
  });

  it("the bullets under a line go along", () => {
    const l = ["- a", "- b", "  - c", "    - d", "- e"];
    expect(tab(l, 1)).toEqual(["- a", "  - b", "    - c", "      - d", "- e"]);
    expect(back(tab(l, 1)!, 1)).toEqual(l);
    expect(back(l, 1)).toEqual(["- a", "b", "- c", "  - d", "- e"]);
  });

  it("several lines at once; empty ones between them stay", () => {
    expect(tab(["a", "", "b"], 0, 2)).toEqual(["- a", "", "- b"]);
    expect(tab(["x", "- a", "- b"], 1, 2)).toEqual(["x", "  - a", "  - b"]);
    expect(tab(["- a", "- b"], 0, 1)).toBeNull();
    expect(back(["- a", "  - b", "c"], 0, 2)).toEqual(["a", "- b", "c"]);
  });
});
