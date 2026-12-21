/**
 * Cài đặt → Model AI: the three speech models compared for a meeting language, best suited first. A product choice
 * per language, kept apart from the registry (which models exist) and the engines (how they run).
 *
 * Vietnamese: the order measured so far (docs/design/models-ram.md "The AI models screen"). English: from what OpenAI
 * publishes about turbo (close to large-v3 on English); not measured here yet.
 */
import type { MeetingLanguage } from "../core/asr.js";
import { t } from "../core/i18n/index.js";
import type { ModelPick } from "../electron/ipc/views.js";

export function speechPicks(language: MeetingLanguage): ModelPick[] {
  const whisper = (id: string, badge: string, blurb: string, recommended = false): ModelPick => ({
    id,
    engine: "whisper-local",
    recommended,
    badge,
    blurb,
  });
  const soniox: ModelPick = {
    id: "soniox",
    engine: "soniox",
    recommended: false,
    badge: t("Real time"),
    blurb: t("Shows the text while people speak. Meeting audio is sent to Soniox."),
  };
  switch (language) {
    case "vi":
      return [
        whisper("large-v3", t("Recommended"), t("Best accuracy for Vietnamese mixed with English."), true),
        whisper("large-v3-turbo", t("Faster"), t("About twice as fast and half the size; a little less accurate.")),
        soniox,
      ];
    case "en":
      return [
        whisper("large-v3-turbo", t("Recommended"), t("Close to Large v3 in English, about twice as fast and half the size."), true),
        whisper("large-v3", t("Largest"), t("The largest Whisper model: slower, and needs more memory.")),
        soniox,
      ];
  }
}
