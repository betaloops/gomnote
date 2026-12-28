/**
 * Onboarding (lần đầu mở app): when to show it. Thuần, có test (test/app/onboarding.test.ts); the screens are in
 * renderer/app/onboarding.ts, the IPC in electron/main/ipc-handlers.ts.
 *
 * Who sees it: a first launch only. "First" = app-state.json has no `onboarding` yet AND there was
 * no config.json before this launch AND no meeting exists: people already using the app (they have
 * a config.json, written on their first launch) never see it by surprise. Once decided, the answer
 * is saved ("pending" until finished or skipped, then "done"), so quitting halfway shows it again.
 */

import type { Config } from "../core/config.js";
import type { ModelsSetup, SetupPlan, SetupService } from "../electron/ipc/views.js";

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

/** Steps of the onboarding, in order (renderer shows them as 1/4 … 4/4). */
const ONBOARDING_STEPS = ["welcome", "models", "permissions", "you"] as const;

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

/**
 * Memory from which the local LLM is proposed. It needs about 6.8 GiB free (adapters/models/ram.ts), which a 16 GB computer
 * has beside a call and a browser. Below 16 because the total the system reports leaves out what the graphics chip keeps.
 * Total, not free, memory: the proposal must not depend on which apps are open. 8 and 12 GB: not measured yet.
 */
export const LOCAL_LLM_RAM = 13 * 2 ** 30;

/** What the "models" step proposes on this computer. It only proposes: Settings → AI models refuses nothing. */
export function modelsSetup(o: {
  totalRam: number;
  /** null = unknown: the download itself checks again. */
  freeDisk: number | null;
  /** To keep free beside the models. */
  diskMargin: number;
  /** Bytes still to download (ModelsSetup.bytes). */
  bytes: ModelsSetup["bytes"];
  textModel: ModelsSetup["textModel"];
  downloading: boolean;
  /** Nothing to ask: every needed model is here, or a choice this step does not show. */
  settled: boolean;
  speech: ModelsSetup["speech"];
  service: ModelsSetup["service"];
  sonioxKey: boolean;
  noOwnSpeech: boolean;
  claudeFound: boolean;
}): ModelsSetup {
  return {
    state: o.downloading ? "downloading" : o.settled ? "ready" : "ask",
    // The LLM is on this computer already: nothing to save by leaving it out.
    plan: o.totalRam >= LOCAL_LLM_RAM || !o.bytes.text ? "all" : "speech",
    textModel: o.textModel,
    bytes: o.bytes,
    room: o.freeDisk === null ? null : Math.max(0, o.freeDisk - o.diskMargin),
    speech: o.speech,
    service: o.service,
    sonioxKey: o.sonioxKey,
    noOwnSpeech: o.noOwnSpeech,
    claudeFound: o.claudeFound,
  };
}

/** The provider a plan writes to config.json; null = leave it. "speech" undoes a service picked before, by going back a step. */
export function planProvider(plan: SetupPlan, now: Config["llm"]["provider"]): "local" | SetupService | null {
  if (plan === "all") return "local";
  if (plan !== "speech") return plan;
  return now === "local" || now === "auto" ? null : "local";
}
