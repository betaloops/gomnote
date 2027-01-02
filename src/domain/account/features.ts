/** What the account may use, as the UI shows it. The only place that decides; the server checks every request anyway. */
import { FEATURES, type Entitlements, type FeatureId, type FeatureState } from "../../core/cloud.js";

/** `e`: the server's last answer, also when offline; null = signed out. */
export function featureState(id: FeatureId, e: Entitlements | null, now: number): FeatureState {
  const grant = e?.features.find((f) => f.id === id);
  if (!grant) return "locked";
  return grant.until !== null && Date.parse(grant.until) <= now ? "expired" : "available";
}

export function featureStates(e: Entitlements | null, now: number): Record<FeatureId, FeatureState> {
  return Object.fromEntries(FEATURES.map((id) => [id, featureState(id, e, now)])) as Record<FeatureId, FeatureState>;
}

/** When the first of the features that work now ends (ISO time); null = none works, or none ends. */
export function proUntil(e: Entitlements | null, now: number): string | null {
  const ends = FEATURES.filter((id) => featureState(id, e, now) === "available").flatMap(
    (id) => e?.features.find((f) => f.id === id)?.until ?? [],
  );
  return ends.sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;
}
