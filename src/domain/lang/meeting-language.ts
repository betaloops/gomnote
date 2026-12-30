/**
 * The meeting's language (config asr.language, Cài đặt → Model AI; kept per meeting in session.json `language`).
 * Always forced, never detected (ADR 0004). "vi" = Vietnamese with English terms mixed in: the config as it is.
 * The summary's language is another matter: read off the text that came out (`summaryLanguage`).
 *
 * "en": the language layers that only make sense in Vietnamese speech are off. Tầng 3 corrects Vietnamese
 * phonetic spellings and look-alikes: in English speech "headline" is a real word, not a misheard "deadline".
 * Term suggestions take every word that cannot be Vietnamese as a candidate: all of them, in English. The context
 * guess writes a Vietnamese prompt sentence.
 */
import type { MeetingLanguage } from "../../core/asr.js";
import type { Config } from "../../core/config.js";
import type { SummaryLanguage } from "../../core/llm.js";
import { stripDiacritics } from "./normalize.js";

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

/** Fewer words than this say nothing about the language of a meeting. */
const MIN_WORDS = 20;
/**
 * Share of words with Vietnamese marks from which a text is Vietnamese. Plain Vietnamese has 0.7–0.8 (README.md, the
 * window's texts), English 0; a sentence with every third word English still 0.4. Half of 0.7 would be the middle: a
 * little lower, because English terms inside Vietnamese are the normal case here.
 */
const MARKED_VI = 0.3;

/** The language most of the transcript is in; too short to tell = `fallback`, the meeting's own. */
export function mostSpoken(segments: readonly { text: string }[], fallback: MeetingLanguage): MeetingLanguage {
  let words = 0;
  let marked = 0;
  for (const s of segments)
    for (const w of s.text.normalize("NFC").match(/\p{L}+/gu) ?? []) {
      words++;
      if (stripDiacritics(w) !== w) marked++;
    }
  return words < MIN_WORDS ? fallback : marked >= words * MARKED_VI ? "vi" : "en";
}

/** The language a meeting's notes are written in: the setting, "auto" = the one most of its transcript is in. */
export const notesLanguage = (cfg: Config, segments: readonly { text: string }[]): MeetingLanguage =>
  summaryLanguage(cfg.llm.summaryLanguage, mostSpoken(segments, cfg.asr.language));

/** The language to write the summary in, from the setting and the language the transcript is mostly in. */
export const summaryLanguage = (choice: SummaryLanguage, spoken: MeetingLanguage): MeetingLanguage => (choice === "auto" ? spoken : choice);
