import { describe, expect, it } from "vitest";
import { hashKeys, mergeApiKeys, type ApiKeys } from "../../src/domain/sync/api-keys.js";

const known = ["a", "b"];
const merge = (base: ApiKeys | null, ours: ApiKeys, theirs: ApiKeys, sent?: ApiKeys) =>
  mergeApiKeys({ base: base && hashKeys(base), sent: sent && hashKeys(sent), ours, theirs, known });

describe("mergeApiKeys", () => {
  it("the side that changed wins, both: ours, which reaches the server later", () => {
    expect(merge({ a: "1" }, { a: "2" }, { a: "1" })).toEqual({ a: "2" });
    expect(merge({ a: "1" }, { a: "1" }, { a: "2" })).toEqual({ a: "2" });
    expect(merge({ a: "1" }, { a: "2" }, { a: "3" })).toEqual({ a: "2" });
    expect(merge({}, { a: "1" }, { b: "2" })).toEqual({ a: "1", b: "2" });
  });

  it("removed on one side: gone, unless the other replaced it", () => {
    expect(merge({ a: "1" }, {}, { a: "1" })).toEqual({});
    expect(merge({ a: "1" }, { a: "1" }, {})).toEqual({});
    expect(merge({ a: "1" }, {}, { a: "2" })).toEqual({ a: "2" });
    expect(merge({ a: "1" }, { a: "2" }, {})).toEqual({ a: "2" });
  });

  it("never agreed: nothing is removed, the account's key wins", () => {
    expect(merge(null, { a: "1", b: "1" }, { a: "2" })).toEqual({ a: "2", b: "1" });
  });

  it("what was sent without an answer counts as ours", () => {
    expect(merge({ a: "1" }, {}, { a: "2" }, { a: "2" })).toEqual({});
    expect(merge(null, { a: "3" }, { a: "2" }, { a: "2" })).toEqual({ a: "3" });
  });

  it("a service this app does not know is passed on", () => {
    expect(merge({ a: "1", z: "1" }, { a: "1" }, { a: "1", z: "1" })).toEqual({ a: "1", z: "1" });
  });
});
