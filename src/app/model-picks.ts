/**
 * Settings → AI models: what each model is good for, and which one of its service is recommended (for speech: per meeting
 * language). A product choice, kept apart from the registry (which models exist) and the engines (how they run).
 *
 * Vietnamese: the order measured so far (docs/design/models-ram.md "The AI models screen"). English: from what OpenAI
 * publishes about turbo (close to large-v3 on English); not measured here yet.
 */
import type { MeetingLanguage } from "../core/asr.js";
import { t } from "../core/i18n/index.js";
import type { ModelNote } from "../electron/ipc/views.js";

/** By registry id, "soniox", and the versions of the project's own model ("max", "fast": which model is behind them may change, so nothing about it is said here). */
export function speechModels(language: MeetingLanguage, soniox: { realtime: boolean; useGlossary: boolean }): Record<string, ModelNote> {
  const vi = language === "vi";
  return {
    "large-v3": {
      recommended: vi,
      blurb: vi ? t("Most accurate for Vietnamese mixed with English") : t("The largest model: slower, needs more memory"),
    },
    "large-v3-turbo": {
      recommended: !vi,
      blurb: vi ? t("About twice as fast, a little less accurate") : t("Close to Large v3 in English, about twice as fast"),
    },
    small: { recommended: false, blurb: t("The lightest; makes many more mistakes") },
    soniox: {
      recommended: false,
      blurb: !soniox.realtime
        ? t("Runs in the cloud, takes no memory here")
        : soniox.useGlossary
          ? t("Shows the text while people speak")
          : t("Shows the text while people speak, does not use your Terms yet"),
    },
    max: { recommended: true, blurb: t("The more careful one; takes no memory here") },
    fast: { recommended: false, blurb: t("Faster; takes no memory here") },
  };
}

/** By registry id, version of the project's own model, or the id the service gives it; one that is not here is shown under its id. */
export function textModels(): Record<string, ModelNote> {
  return {
    max: { recommended: true, blurb: t("The most thorough one, good for long meetings") },
    fast: { recommended: false, blurb: t("Faster, good for short meetings") },
    "qwen3.5-9b": { recommended: true, blurb: t("Nothing leaves this computer; weaker on long meetings") },
    "claude-opus-5-6": { name: "Claude Opus 5.6", recommended: true, blurb: t("Good for long meetings") },
    "claude-opus-5-5": { name: "Claude Opus 5.5", recommended: false, blurb: t("The Opus before it") },
    "claude-sonnet-5-5": { name: "Claude Sonnet 5.5", recommended: false, blurb: t("Lighter than Opus") },
    "gpt-6.2-astra": { name: "GPT-6.2 Astra", recommended: false, blurb: t("The most expensive one here") },
    "gpt-6.2-sol": { name: "GPT-6.2 Sol", recommended: false, blurb: t("Mid-priced") },
    "gpt-6-luna": { name: "GPT-6 Luna", recommended: false, blurb: t("The cheapest one here") },
  };
}
