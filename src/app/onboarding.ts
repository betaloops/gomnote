/**
 * Onboarding (lần đầu mở app): when to show it. Thuần, có test (test/app/onboarding.test.ts); the screens are in
 * renderer/app/onboarding.ts, the IPC in electron/main/ipc-handlers.ts.
 *
 * Who sees it: a first launch only. "First" = app-state.json has no `onboarding` yet AND there was
 * no config.json before this launch AND no meeting exists: people already using the app (they have
 * a config.json, written on their first launch) never see it by surprise. Once decided, the answer
 * is saved ("pending" until finished or skipped, then "done"), so quitting halfway shows it again.
 */

export type OnboardingPref = "pending" | "done";

function isOnboardingPref(v: unknown): v is OnboardingPref {
  return v === "pending" || v === "done";
}

/** The value to keep in app-state.json: what was saved, else decided now from what this computer has. */
export function initialOnboarding(saved: unknown, ctx: { hadConfig: boolean; hasMeetings: boolean }): OnboardingPref {
  if (isOnboardingPref(saved)) return saved;
  return ctx.hadConfig || ctx.hasMeetings ? "done" : "pending";
}

/**
 * Show it at launch? `forced` = <PREFIX>_ONBOARDING=1 or a screenshot of it. Dev runs (screenshot,
 * self-test, audio-mock) never show it unasked: their screenshots must not change with the user's
 * app-state.json.
 */
export function showOnboarding(pref: OnboardingPref, o: { isolated: boolean; forced: boolean }): boolean {
  if (o.forced) return true;
  return !o.isolated && pref === "pending";
}

/** Steps of the onboarding, in order (renderer shows them as 1/3 … 3/3). */
const ONBOARDING_STEPS = ["welcome", "permissions", "you"] as const;

/** "onboarding", "onboarding:2", "onboarding:permissions" (screenshot view) → step index; null = not onboarding. */
export function parseOnboardingView(view: string): number | null {
  const m = /^onboarding(?::(\w+))?$/.exec(view);
  if (!m) return null;
  if (!m[1]) return 0;
  const byName = (ONBOARDING_STEPS as readonly string[]).indexOf(m[1]);
  if (byName >= 0) return byName;
  const n = Number(m[1]);
  return Number.isInteger(n) && n >= 1 && n <= ONBOARDING_STEPS.length ? n - 1 : 0;
}
