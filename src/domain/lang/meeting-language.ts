/**
 * The meeting's language (config asr.language, Cài đặt → Model AI; kept per meeting in session.json `language`).
 * Always forced, never detected (ADR 0004). "vi" = Vietnamese with English terms mixed in: the config as it is.
 *
 * "en": the language layers that only make sense in Vietnamese speech are off. Tầng 3 corrects Vietnamese
 * phonetic spellings and look-alikes: in English speech "headline" is a real word, not a misheard "deadline".
 * Term suggestions take every word that cannot be Vietnamese as a candidate: all of them, in English. The context
 * guess writes a Vietnamese prompt sentence. Summaries stay in Vietnamese (prompts/context.ts tells the LLM).
 */
import type { MeetingLanguage } from "../../core/asr.js";
import type { Config } from "../../core/config.js";

/** Tầng 1 sentence of an English meeting (the glossary file's template is Vietnamese). */
export const EN_PROMPT_TEMPLATE = "A meeting about {terms}.";

/** Language of a recorded meeting: meetings without one were made when only Vietnamese existed. */
export function sessionLanguage(meta: { language?: MeetingLanguage }): MeetingLanguage {
  return meta.language ?? "vi";
}

/** The config a meeting in this language runs with. */
export function forMeetingLanguage(cfg: Config, language: MeetingLanguage = cfg.asr.language): Config {
  if (language === "vi") return cfg.asr.language === "vi" ? cfg : { ...cfg, asr: { ...cfg.asr, language } };
  return {
    ...cfg,
    asr: { ...cfg.asr, language, soniox: { ...cfg.asr.soniox, languageHints: [language] } },
    layers: { ...cfg.layers, lexicon: false },
    live: { ...cfg.live, termHints: false, autoContext: false },
    llm: { ...cfg.llm, termHints: false },
  };
}
