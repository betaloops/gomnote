/** Tầng 1: the whisper prompt sentence from the meeting's terms. */
import { asrEngineDef } from "../../adapters/asr/engine.js";
import type { Config } from "../../core/config.js";
import { buildPrompt, buildTopicPrompt, estimateWhisperTokens } from "../../domain/lang/glossary.js";
import { GlossaryRepo } from "../../adapters/storage/glossary.js";
import { EN_PROMPT_TEMPLATE } from "../../domain/lang/meeting-language.js";
import { promptTermOrder } from "../../domain/lang/meeting-context.js";
import { REFINE_SYSTEM } from "../../domain/lang/refine.js";
import { SUMMARY_SYSTEM, summarySystem } from "../../domain/summarize/summarize.js";
import type { SummaryTemplate } from "../../core/data.js";
import type { RunContext } from "../stage.js";

/**
 * Tầng 1: the whisper prompt built from the meeting's terms (in their order). With the meeting's context sentence
 * (`about`, guessed from the first minutes): "{about}. Bàn về {a few terms}." (lab #4: a topic sentence helped more than
 * a longer term list), the terms heard in the meeting (`heard`, session.json heardTerms) first. Without one: the
 * glossary's sentence template with the terms ("Cuộc họp về {terms}."). An English meeting always gets the term sentence,
 * in English: the context is a Vietnamese sentence.
 */
export function sessionPrompt(cfg: Config, terms: string[], about = "", heard: string[] = []) {
  const glossary = new GlossaryRepo(cfg.paths.glossaryFiles).load();
  const sessionTerms = [...terms];
  const custom = cfg.asr.promptText.trim();
  if (cfg.asr.usePrompt && custom) {
    // Benchmark knob: the exact text, not truncated (whisper keeps the last ~224 tokens itself).
    // Whole words only: "CA" is not used by "campaign".
    const has = (t: string) =>
      new RegExp(`(?<![\\p{L}\\p{N}])${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu").test(custom);
    const used = sessionTerms.filter(has);
    return { sessionTerms, prompt: custom, used, overBudget: estimateWhisperTokens(custom) > cfg.asr.promptTokenBudget };
  }
  if (cfg.asr.usePrompt && cfg.asr.language === "en") {
    const en = buildPrompt(EN_PROMPT_TEMPLATE, promptTermOrder([], sessionTerms, heard), cfg.asr.promptTokenBudget, "and");
    return { sessionTerms, ...en, overBudget: false };
  }
  const topic = cfg.asr.usePrompt && about.trim();
  const { prompt, used } = topic
    ? buildTopicPrompt(about, promptTermOrder([], sessionTerms, heard), cfg.asr.promptTokenBudget)
    : cfg.asr.usePrompt
      ? buildPrompt(glossary.promptTemplate, sessionTerms, cfg.asr.promptTokenBudget)
      : { prompt: "", used: [] as string[] };
  return { sessionTerms, prompt, used, overBudget: false };
}

/**
 * The sentence the app sends as tầng 1 for these tags, whatever the benchmark knobs say
 * (asr.promptText, --no-prompt): `gomnote prompt`, for gomnote-lab to start a custom prompt from.
 */
export function appPrompt(cfg: Config, terms: string[], about = "", heard: string[] = [], template?: SummaryTemplate) {
  const { prompt, used, sessionTerms } = sessionPrompt(
    { ...cfg, asr: { ...cfg.asr, usePrompt: true, promptText: "" } },
    terms,
    about,
    heard,
  );
  return {
    prompt,
    used,
    terms: sessionTerms.length,
    tokens: estimateWhisperTokens(prompt),
    budget: cfg.asr.promptTokenBudget,
    /** Tầng 4 system prompt the app uses (its config, else the built-in one). */
    refineSystem: cfg.llm.refineSystem?.trim() || REFINE_SYSTEM,
    /** Summary system prompt (writing pass) the app uses (its config, else the built-in one). */
    summarySystem: cfg.llm.summarySystem?.trim() || (template ? summarySystem(false, "", template) : SUMMARY_SYSTEM),
  };
}

/** Build the prompt and say whether it reaches the engine (that is the engine's to say: adapters/asr/engine.ts). */
export function promptStage(ctx: RunContext): void {
  const { cfg, log } = ctx;
  const { sessionTerms, prompt, used, overBudget } = sessionPrompt(cfg, ctx.input.terms, ctx.input.about, ctx.input.heard);
  if (overBudget) log(`prompt: custom text is over asr.promptTokenBudget (${cfg.asr.promptTokenBudget}); whisper keeps only its end`);
  const def = asrEngineDef(cfg);
  const use = def.promptUse(cfg);
  // Not sent = not recorded as used.
  ctx.promptSent = cfg.asr.usePrompt && use.sent;
  log(
    ctx.promptSent
      ? `prompt (${used.length} terms): ${prompt}`
      : cfg.asr.usePrompt && !use.sent
        ? `prompt: not sent (${use.why})`
        : "prompt: disabled",
  );
  for (const line of def.logLines?.(cfg) ?? []) log(line);
  ctx.sessionTerms = sessionTerms;
  ctx.prompt = prompt;
  ctx.used = used;
}
