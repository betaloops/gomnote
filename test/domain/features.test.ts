import { describe, expect, it } from "vitest";
import { featureState, featureStates } from "../../src/domain/account/features.js";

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
