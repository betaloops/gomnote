/**
 * The LLM phase: tầng 4 + summary + term hints. The provider exists only inside `llmPhase` and is stopped in
 * `finally` (a local model is unloaded); the phase runs only after the ASR phase has stopped its engine, so
 * the two models never share RAM (ADR 0006, docs/decisions/0006-ram-sequential.md). A local model is loaded only now.
 * An LLM failure must never lose the transcript that ASR already produced: every stage here is skippable.
 */
import { t as tr } from "../../core/i18n/index.js";
import { GlossaryRepo } from "../../adapters/storage/glossary.js";
import { refine } from "../../domain/lang/refine.js";
import { mostSpoken, summaryLanguage } from "../../domain/lang/meeting-language.js";
import { suggestTerms } from "../../domain/lang/term-hints.js";
import type { PromptContext } from "../../domain/prompts/context.js";
import type { LLMProvider } from "../../core/llm.js";
import { summarize } from "../../domain/summarize/summarize.js";
import { timed, type RunContext } from "../stage.js";

/** What every prompt is told about the user (profile.about) and the language spoken. */
function promptContext(ctx: RunContext): PromptContext {
  return { about: ctx.cfg.profile.about, language: ctx.cfg.asr.language };
}

/** For the summary: the language is the one of the transcript (Soniox writes what it hears, whatever the setting). */
function summaryContext(ctx: RunContext): PromptContext {
  const language = mostSpoken(ctx.segments, ctx.cfg.asr.language);
  return { ...promptContext(ctx), language, write: summaryLanguage(ctx.cfg.llm.summaryLanguage, language) };
}

/** A step that uses the loaded LLM. */
export type LlmStage = (ctx: RunContext, llm: LLMProvider) => Promise<void>;

/** Resolve, load, run `stages` in order, unload. No LLM (none configured, or it failed to load) = stages skipped. */
export async function llmPhase(ctx: RunContext, stages: LlmStage[]): Promise<void> {
  const { cfg, log, deps } = ctx;
  let llm: LLMProvider | null = null;
  if (cfg.layers.refine || cfg.layers.summarize) {
    const choice = deps.resolveLlm(cfg);
    if (choice.kind === "none") {
      log(`llm: none (${choice.reason})`);
      ctx.warnings.push(tr("No LLM, so no proofreading and no summary: {reason}.", { reason: choice.reason }));
    } else {
      llm = deps.createProvider(cfg, choice);
      if (llm) llm.log = (m) => log(`llm: ${m}`);
      log(`llm: ${choice.label}${llm?.start ? " (loading)" : ""}`);
    }
  }
  try {
    if (llm?.start) {
      try {
        ctx.emit({ t: "llm-load" });
        await timed(ctx, "llm_load", () => llm!.start!());
        log("llm: ready");
      } catch (e) {
        log(`llm failed to start: ${(e as Error).message}`);
        ctx.warnings.push(tr("Could not load the local LLM: {error}", { error: (e as Error).message.split("\n")[0]! }));
        llm = null;
      }
    }
    ctx.llmLabel = llm?.label;
    if (llm) for (const stage of stages) await stage(ctx, llm);
  } finally {
    if (llm?.stop) {
      await llm.stop();
      log("llm stopped (model unloaded)");
    }
  }
}

/** Tầng 4, unless the provider opts out (core/llm.ts ProviderStages; the local model by default). */
export const refineStage: LlmStage = async (ctx, llm) => {
  const { cfg } = ctx;
  if (!cfg.layers.refine) return;
  ctx.refineOn = llm.stages?.refine !== false;
  if (!ctx.refineOn) {
    ctx.log("tầng 4: skipped for the local model (llm.local.refine=false)");
    return;
  }
  if (!ctx.segments.length) return;
  const r = await timed(ctx, "refine", () =>
    refine(
      ctx.segments,
      llm,
      {
        window: cfg.llm.refineWindow,
        context: cfg.llm.refineContext,
        effort: cfg.llm.refineEffort,
        sessionTerms: ctx.sessionTerms,
        system: cfg.llm.refineSystem,
        promptContext: promptContext(ctx),
        onProgress: (done, total) => ctx.emit({ t: "refine", done, total }),
      },
      ctx.log,
    ),
  );
  ctx.segments = r.segments;
  ctx.corrections.push(...r.corrections);
  ctx.rejected = r.rejected.length;
  ctx.dataset?.write("refine-rejected.json", r.rejected);
};

/** Summary (+ title). A failure is a warning in the note. */
export const summaryStage: LlmStage = async (ctx, llm) => {
  const { cfg, log } = ctx;
  if (!cfg.layers.summarize || !ctx.segments.length) return;
  try {
    log("summary: generating");
    ctx.emit({ t: "summary", step: "generate" });
    const r = await timed(ctx, "summary", () =>
      summarize(ctx.segments, llm, cfg.llm.summaryEffort, log, {
        outline: !!llm.stages?.outline,
        outlineEffort: llm.stages?.outline?.effort,
        speakers: ctx.speakers,
        userNotes: ctx.input.userNotes,
        system: cfg.llm.summarySystem,
        template: ctx.input.template,
        context: summaryContext(ctx),
        onStep: (step, done, total) => ctx.emit({ t: "summary", step, done, total }),
      }),
    );
    ctx.summary = r.markdown;
    ctx.summaryNote = r.note;
    ctx.autoTitle = r.title;
    if (ctx.autoTitle) log(`summary: title "${ctx.autoTitle}"`);
  } catch (e) {
    log(`summary failed: ${(e as Error).message}`);
    ctx.warnings.push(tr("Could not create the summary: {error}", { error: (e as Error).message }));
  }
};

/** Terms for the glossary review queue (llm.termHints): a small call on candidates only; failing it loses nothing. */
export const termHintsStage: LlmStage = async (ctx, llm) => {
  const { cfg } = ctx;
  if (!cfg.layers.summarize || !cfg.llm.termHints || !ctx.segments.length) return;
  try {
    const files = cfg.paths.glossaryFiles;
    ctx.termHints = await timed(ctx, "terms", () =>
      suggestTerms(
        ctx.segments,
        llm,
        {
          glossaryTerms: [...new GlossaryRepo(files).terms(), ...ctx.sessionTerms],
          ignore: new GlossaryRepo(files).ignored(),
          context: promptContext(ctx),
        },
        ctx.log,
      ),
    );
  } catch (e) {
    ctx.log(`terms failed: ${(e as Error).message}`);
  }
};
