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
