import { describe, expect, it } from "vitest";
import { featureState, featureStates, proUntil } from "../../src/domain/account/features.js";

const now = Date.UTC(2026, 0, 10);
const until = (t: string | null) => ({ features: [{ id: "sync", until: t }] });

describe("featureState", () => {
  it("signed out or not granted = locked", () => {
    expect(featureState("sync", null, now)).toBe("locked");
    expect(featureState("sync", { features: [] }, now)).toBe("locked");
  });
  it("available up to its end date, then expired", () => {
    expect(featureState("sync", until(null), now)).toBe("available");
    expect(featureState("sync", until("2026-01-10T00:00:00.001Z"), now)).toBe("available");
    expect(featureState("sync", until("2026-01-10T00:00:00.000Z"), now)).toBe("expired");
  });
  it("a feature this build does not know is ignored", () => {
    expect(featureStates({ features: [{ id: "later", until: null }] }, now)).toEqual({ sync: "locked", llm: "locked" });
  });
});

describe("proUntil", () => {
  const grants = (...all: [string, string | null][]) => ({ features: all.map(([id, t]) => ({ id, until: t })) });
  it("the first end among the features that work now", () => {
    expect(proUntil(grants(["sync", "2026-02-01T00:00:00Z"], ["llm", "2026-01-20T00:00:00Z"]), now)).toBe("2026-01-20T00:00:00Z");
    expect(proUntil(grants(["sync", "2026-02-01T00:00:00Z"], ["llm", "2026-01-01T00:00:00Z"]), now)).toBe("2026-02-01T00:00:00Z");
    expect(proUntil(grants(["sync", null], ["llm", "2026-01-20T00:00:00Z"]), now)).toBe("2026-01-20T00:00:00Z");
  });
  it("null without an end, without Pro, and for a feature this build does not know", () => {
    for (const e of [
      null,
      grants(),
      grants(["sync", null]),
      grants(["sync", "2026-01-01T00:00:00Z"]),
      grants(["later", "2026-02-01T00:00:00Z"]),
    ])
      expect(proUntil(e, now)).toBeNull();
  });
});
