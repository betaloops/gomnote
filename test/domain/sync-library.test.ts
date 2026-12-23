/** Merging folders, terms, fixes, templates and contacts of two computers. */
import { describe, expect, it } from "vitest";
import { parsePart } from "../../src/core/schema/sync.js";
import type { LibraryPart } from "../../src/core/schema/sync-library.js";
import { isEmptyLibrary, mergeLibrary } from "../../src/domain/sync/library.js";

/** Lists as the tests read them. */
type LibraryEntries = { id: string; name: string; term: string; template: string }[];
const starter = [{ term: "KPI", tags: ["core"], priority: 70 }];
const part = (name: string, o: object) => parsePart(name, { schema: 1, ...o }) as LibraryPart;
const run = (name: string, base: object | null, ours: object, theirs: object | null) => {
  const p = (o: object | null) => o && part(name, o);
  const { merged, moved } = mergeLibrary(name, p(base), p(ours)!, p(theirs), { computer: "B", starter });
  // What was merged is the same again after it arrived: no back and forth.
  expect(mergeLibrary(name, p(theirs), merged, p(theirs), { computer: "B", starter }).merged).toEqual(merged);
  expect(mergeLibrary(name, merged, merged, merged, { computer: "B", starter })).toEqual({ merged, moved: new Map() });
  return { merged: merged as unknown as { [list: string]: LibraryEntries }, moved: Object.fromEntries(moved) };
};

describe("folders", () => {
  const f = (id: string, name: string, o: object = {}) => ({ id: `f${id.repeat(6)}`, name, ...o });
  const go = (base: object[] | null, ours: object[], theirs: object[]) => {
    const r = run("folders", base && { folders: base }, { folders: ours }, { folders: theirs });
    return { names: r.merged.folders!.map((x) => x.name), moved: r.moved, list: r.merged.folders! };
  };
  const [a, b, c] = [f("a", "A"), f("b", "B"), f("c", "C")];

  it("added on both, removed on one, renamed on the other", () => {
    expect(go([a, b], [a, b, c], [a, b, f("d", "D")]).names).toEqual(["A", "B", "D", "C"]);
    expect(go([a, b], [b], [a, b]).names).toEqual(["B"]);
    expect(go([a, b], [a, b], [b]).names).toEqual(["B"]);
    expect(go([a, b], [f("a", "A2"), b], [a, f("b", "B2")]).names).toEqual(["A2", "B2"]);
    expect(go([a], [f("a", "ours")], [f("a", "theirs")]).names).toEqual(["ours"]);
  });

  it("removed on one, changed on the other: stays", () => {
    expect(go([a, b], [b], [f("a", "A2"), b]).names).toEqual(["A2", "B"]);
    expect(go([a, b], [f("a", "A2"), b], [b]).names).toEqual(["B", "A2"]);
  });

  it("its template: set, taken off", () => {
    const t = f("a", "A", { template: "daily" });
    expect(go([a], [t], [f("a", "A2")]).list).toEqual([f("a", "A2", { template: "daily" })]);
    expect(go([t], [a], [f("a", "A2", { template: "daily" })]).list).toEqual([f("a", "A2", { template: "" })]);
  });

  it("no base: all of both; the same name is one folder, and the meetings here move to it", () => {
    const r = go(null, [f("c", "team a", { template: "daily" }), b], [f("a", "Team A")]);
    expect(r.names).toEqual(["Team A", "B"]);
    expect(r.moved).toEqual({ [f("c", "").id]: f("a", "").id });
    expect(r.list[0]!.template).toBe("daily");
  });

  it("two folders everybody has get one name: both stay, told apart", () => {
    const r = go([a, b], [a, f("b", "Z")], [f("a", "z"), b]);
    expect(r).toMatchObject({ names: ["z", "Z (2)"], moved: {} });
    const long = "x".repeat(60);
    expect(go([a, b], [a, f("b", long)], [f("a", long), b]).names[1]).toBe(`${"x".repeat(56)} (2)`);
  });

  it("what a newer app added to a folder stays when this one saves the list without it", () => {
    const t = f("a", "A", { color: "red" });
    expect(go([t], [f("a", "A2")], [t]).list[0]).toMatchObject({ name: "A2", color: "red" });
    expect(go([t, b], [f("a", "A2"), b], [t]).list[0]).toMatchObject({ name: "A2", color: "red" });
  });
});

describe("terms and fixes", () => {
  const t = (term: string, o: object = {}) => ({ term, tags: ["core"], priority: 90, ...o });
  const kpi = { term: "KPI", tags: ["core"], priority: 70 };
  const go = (base: object[] | null, ours: object[], theirs: object[]) =>
    run("terms", base && { terms: base }, { terms: ours }, { terms: theirs }).merged.terms!.map((x) => x.term);

  it("added and removed on both; the case of letters makes no other term", () => {
    expect(go([t("a"), t("b")], [t("a"), t("c")], [t("b"), t("a"), t("D")])).toEqual(["a", "D", "c"]);
    expect(go(null, [t("roas"), t("x")], [t("ROAS")])).toEqual(["ROAS", "x"]);
  });

  it("starter terms: those the account does not have do not come back from a new computer", () => {
    expect(go(null, [kpi, t("x")], [t("y")])).toEqual(["y", "x"]);
    expect(go(null, [kpi], [kpi, t("y")])).toEqual(["KPI", "y"]);
    // Typed by the user: theirs.
    expect(go(null, [t("KPI")], [t("y")])).toEqual(["y", "KPI"]);
    // The first computer sends them.
    expect(run("terms", null, { terms: [kpi] }, null).merged.terms).toHaveLength(1);
  });

  it("dismissed suggestions and other fields of the file", () => {
    const { merged } = run(
      "terms",
      { terms: [], ignore: ["a", "b"], _comment: "x" },
      { terms: [], ignore: ["b", "c"], _comment: "x" },
      { terms: [], ignore: ["a", "b", "d"], _comment: "x", later: 1 },
    );
    expect(merged).toMatchObject({ ignore: ["b", "d", "c"], _comment: "x", later: 1, tags: [] });
  });

  it("fixes: what was heard adds up, term by term", () => {
    const e = (term: string, ...variants: string[]) => ({ term, variants });
    const go = (base: object[] | null, ours: object[], theirs: object[]) =>
      run("fixes", base && { entries: base }, { entries: ours }, { entries: theirs }).merged.entries;
    expect(go(null, [e("deadline", "đét lai", "x")], [e("Deadline", "đét lai", "y"), e("KPI", "k")])).toEqual([
      e("Deadline", "đét lai", "x", "y"),
      e("KPI", "k"),
    ]);
    expect(go([e("a", "1", "2")], [e("a", "2", "3")], [e("a", "1", "2", "4")])).toEqual([e("a", "2", "3", "4")]);
  });

  it("nothing of the user's: starter terms and empty lists", () => {
    const empty = (name: string, o: object) => isEmptyLibrary(name, part(name, o), starter);
    expect(empty("terms", { terms: [kpi], _comment: "x" })).toBe(true);
    expect(empty("terms", { terms: [kpi], ignore: ["x"] })).toBe(false);
    expect(empty("terms", { terms: [] })).toBe(false); // deleted by the user
    expect(empty("terms", { terms: [t("x")] })).toBe(false);
    expect(empty("folders", { folders: [] })).toBe(true);
    expect(empty("fixes", { entries: [{ term: "a", variants: ["b"] }] })).toBe(false);
  });
});

describe("templates", () => {
  const t = (id: string, o: object = {}) => ({ id, name: "N", hint: "", sections: [], rules: "", ...o });
  const go = (base: object[] | null, ours: object[], theirs: object[]) =>
    run("templates", base && { templates: base }, { templates: ours }, { templates: theirs }).merged.templates;

  it("different fields meet; the same text changed twice is kept twice", () => {
    expect(go([t("daily")], [t("daily", { rules: "r" })], [t("daily", { hint: "h" })])).toEqual([
      t("daily", { rules: "r", hint: "h", other: true }),
    ]);
    const r = go([t("daily")], [t("daily", { rules: "ours", hint: "h" })], [t("daily", { rules: "theirs" })]);
    expect(r).toEqual([
      t("daily", { rules: "theirs", other: true }),
      t(expect.stringMatching(/^t[0-9a-f]{10}$/) as unknown as string, { name: "N (B)", rules: "ours", hint: "h", other: true }),
    ]);
  });

  it("no base: an edited built-in template on both computers is kept twice, an equal one once", () => {
    expect(go(null, [t("daily", { rules: "x" }), t("taaaaaa")], [t("daily", { rules: "y" })])).toHaveLength(3);
    expect(go(null, [t("daily", { rules: "x" })], [t("daily", { rules: "x" })])).toHaveLength(1);
  });
});

describe("contacts", () => {
  const v = (id: string, name: string, sec: number, o: object = {}) => ({
    ...{ id, name, title: "", centroid: [sec, 1], sec, createdAt: "2026-01-01", updatedAt: `t${sec}` },
    ...o,
  });
  const go = (base: object[] | null, ours: object[], theirs: object[]) => {
    const r = run("voices/m", base && { voices: base }, { voices: ours }, { voices: theirs });
    return { list: r.merged.voices!, moved: r.moved };
  };

  it("the voice made from more speech stays, whoever changed the name", () => {
    const was = v("1", "Lan", 10);
    expect(go([was], [v("1", "Lan", 30)], [v("1", "Lan Anh", 20)]).list).toEqual([v("1", "Lan Anh", 30)]);
    expect(go([was], [v("1", "Lan", 20, { title: "PM" })], [v("1", "Lan", 30)]).list).toEqual([v("1", "Lan", 30, { title: "PM" })]);
    // Only one side changed it: that one, also when it is shorter.
    expect(go([v("1", "Lan", 50)], [v("1", "Lan 2", 50)], [v("1", "Lan", 5)]).list).toEqual([v("1", "Lan 2", 5)]);
  });

  it("the same name is one contact: the account's, with the longer voice", () => {
    const r = go(null, [v("2", "lan ", 30, { title: "PM" }), v("3", "Huy", 5)], [v("1", "Lan", 10)]);
    expect(r.list).toEqual([v("1", "Lan", 30, { title: "PM" }), v("3", "Huy", 5)]);
    expect(r.moved).toEqual({ 2: "1" });
    const both = go([v("1", "A", 5), v("2", "B", 5)], [v("1", "A", 5), v("2", "C", 5)], [v("1", "C", 5), v("2", "B", 5)]);
    expect(both).toEqual({ list: [v("1", "C", 5)], moved: { 2: "1" } });
  });

  it("deleted here, named again there: stays", () => {
    expect(go([v("1", "Lan", 5)], [], [v("1", "Lan", 9)]).list).toHaveLength(1);
    expect(go([v("1", "Lan", 5)], [], [v("1", "Lan", 5)]).list).toHaveLength(0);
  });
});

it("an entry this app cannot use: the part is not read, so that nothing in it looks deleted", () => {
  expect(() => part("folders", { folders: [{ id: "new-kind", name: "x" }] })).toThrow();
  expect(() => part("templates", { templates: [{ id: "t123456", name: "" }] })).toThrow();
  expect(() => parsePart("folders", { schema: 2, folders: [] })).toThrow(/format 2/);
});
