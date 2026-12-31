#!/usr/bin/env node
/**
 * Step-1 CLI. No Electron, no UI.
 *
 *   npm run cli -- run meeting.m4a --topic du-an-a
 *   npm run cli -- run --me me.opus --them them.opus --topic du-an-a,khach-hang-b
 *   npm run cli -- run --session ~/Library/Application\ Support/gomnote/recordings/2026-01-15-0930
 *   npm run cli -- join <session-dir>
 *   npm run cli -- models pull large-v3
 */
import { mergeTermHints } from "../domain/lang/term-hints.js";
import fs from "node:fs";
import path from "node:path";
import { Command } from "commander";
import { APP, env } from "../core/app.js";
import { loadConfig, type Config, type DeepPartial } from "../core/config.js";
import { MODELS, pullModel } from "../adapters/models/registry.js";
import { createProvider, resolveLlm, setChoiceModel } from "../adapters/llm/index.js";
import { NoteRepo } from "../adapters/storage/notes.js";
import {
  DEFAULT_DEPS,
  appPrompt,
  resummarizePipeline,
  runPipeline,
  summarizeTranscript,
  transcriptInput,
  type NoteTranscript,
  type RunInput,
} from "../pipeline/runner.js";
import { shownTranscript } from "../domain/output/markdown.js";
import { BUILT_IN_TEMPLATES, builtInTemplate, resolveTemplate } from "../domain/prompts/templates.js";
import type { SummaryTemplate } from "../core/data.js";
import { TemplateRepo } from "../adapters/storage/templates.js";
import { summaryTrace } from "../pipeline/summary-trace.js";
import { emitterFromEnv } from "../core/pipeline-events.js";
import { orderTerms, selectTerms } from "../domain/lang/glossary.js";
import { forMeetingLanguage, sessionLanguage } from "../domain/lang/meeting-language.js";
import { guessContext, promptTermOrder, saidTerms, upTo } from "../domain/lang/meeting-context.js";
import { GlossaryRepo, LexiconRepo } from "../adapters/storage/glossary.js";
import { simulateLiveTerms } from "../domain/lang/live-terms.js";
import { liveStats, beforeContext, readLive } from "../pipeline/live/store.js";
import { runLive } from "../pipeline/live/worker.js";
import { sessionAudioFile, sessionTrackFiles } from "../adapters/recorder/join.js";
import { readSession, readUserNotes, updateSession, SessionRepo } from "../adapters/storage/sessions.js";
import { recordMock } from "../adapters/recorder/mock/mock-source.js";
import { loadAudio } from "../adapters/audio/decode.js";
import { exportMeetingAudio } from "../adapters/audio/export.js";
import type { Segment, Track } from "../core/types.js";
import { setLang, t as tr } from "../core/i18n/index.js";

// The app passes its UI language (<PREFIX>_UI_LANG): errors and note warnings it shows follow it. Terminal: English.
setLang(env("UI_LANG") === "vi" ? "vi" : "en");

const log = (m: string) => console.error(`[${new Date().toISOString().slice(11, 19)}] ${m}`);
const list = (v: string) =>
  v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/** Track of a note's source file (me.opus, them.joined.opus…; anything else: one mixed track). */
/**
 * Dataset flags over the config (off by default): `--dataset` turns it on, `--no-dataset` off, `--dataset-no-audio` on
 * without copying audio (the benchmark repo passes it). No flag: the config decides.
 */
function datasetOverride(o: Record<string, unknown>): { dataset?: Partial<Config["dataset"]> } {
  if (o.dataset === false) return { dataset: { enabled: false } };
  if (o.datasetNoAudio) return { dataset: { enabled: true, copyAudio: false } };
  if (o.dataset === true) return { dataset: { enabled: true } };
  return {};
}

function trackOfSource(file: string): Track {
  const b = path.basename(file);
  return b.startsWith("me.") ? "me" : b.startsWith("them.") ? "them" : "mixed";
}

const TEMPLATE_IDS = BUILT_IN_TEMPLATES.map((t) => t.id).join(" | ");

/** The user's own templates (templates.json the app passes as --templates); none without the option. */
function ownTemplates(file: string | undefined): SummaryTemplate[] {
  return file ? new TemplateRepo(file).load() : [];
}

/**
 * --template <id>: a built-in template, or one of `own` (--templates). An unknown id is an error (a typo would silently
 * summarize as "general").
 */
function templateOption(id: string | undefined, own: SummaryTemplate[] = []): SummaryTemplate | undefined {
  if (!id) return undefined;
  const t = own.find((x) => x.id === id) ?? builtInTemplate(id);
  if (!t) throw new Error(`Unknown --template "${id}" (${TEMPLATE_IDS}${own.length ? ` | ${own.map((x) => x.id).join(" | ")}` : ""})`);
  return t;
}

const program = new Command().name(APP.id).description(`${APP.name} — ${APP.tagline}`).showHelpAfterError();

program
  .command("run")
  .description("Transcribe + clean + summarize audio into one .md")
  .argument("[file]", "single mixed recording (wav/m4a/mp3/opus)")
  .option("--me <file>", "mic track (me.opus)")
  .option("--them <file>", "system-audio track (them.opus)")
  .option("--session <dir>", "recorder session folder (joins crash-restart parts, uses its terms/title)")
  .option(
    "--topic <tags>",
    "glossary file tags for this meeting (lab), comma-separated ('all' for every term); with --session: instead of its terms",
    list,
    [] as string[],
  )
  .option("--terms <terms>", "extra terms for this meeting, comma-separated", list, [] as string[])
  .option("--title <title>", "note title")
  .option("--about <text>", "the meeting's context sentence, heads the whisper prompt; with --session: instead of its own")
  .option("-o, --out <file>", "output .md path")
  .option("--config <file>", "JSON config overrides")
  .option(
    "--engine <id>",
    "ASR engine adapter: whisper-local | openai-compatible (asr.cloud in --config) | soniox (SONIOX_API_KEY) | hosted (only from the app)",
  )
  .option(
    "--model <id|path>",
    `whisper model: ${MODELS.filter((m) => m.kind === "whisper")
      .map((m) => m.id)
      .join(" | ")} | path to ggml (needs <path>.license.json)`,
  )
  .option("--no-prompt", "disable tầng 1 (initial_prompt)")
  .option("--prompt-text <text>", "send this exact initial_prompt instead of the glossary sentence (tags still feed tầng 3)")
  .option("--no-lexicon", "disable tầng 3 (phonetic lexicon)")
  .option("--no-refine", "disable tầng 4 (LLM correction)")
  .option("--no-summary", "skip the summary")
  .option(
    "--llm <provider>",
    "auto (default: first of ANTHROPIC_API_KEY / OPENAI_API_KEY, else local) | anthropic | openai | local | claude-code | custom (llm.custom in --config) | cloud (only from the app)",
  )
  .option("--llm-model <id>", "model of the chosen provider (llm.model / llm.openai.model / llm.claudeCode.model, e.g. claude-opus-5-6)")
  .option("--no-llm", "disable all LLM calls (tầng 4 + summary)")
  .option("--notes <file>", "the user's notes for the summary (default with --session: its notes.md)")
  .option("--template <id>", `summary template (default with --session: its own, else general): ${TEMPLATE_IDS}`)
  .option("--templates <file>", "the user's own summary templates (templates.json), for --template")
  .option("--no-live", "--session: ignore the near-live transcript (live.jsonl) and transcribe everything again")
  .option("--summary-only", "--session: summarize again from the note's transcript (version shown), no ASR; a new version of the note")
  .option("--dataset", "write dataset logs (audio + transcript of every layer, on this machine; off by default)")
  .option("--no-dataset", "do not write dataset logs, whatever the config says")
  .option("--dataset-no-audio", "write dataset logs, referencing the source audio instead of copying it")
  .action(async (file: string | undefined, o: Record<string, unknown>) => {
    const tracks: { track: Track; file: string }[] = [];
    const session = o.session as string | undefined;
    const topics = o.topic as string[];
    let sessionTerms: string[] | undefined;
    let title = o.title as string | undefined;
    let about = o.about as string | undefined;
    let heard: string[] | undefined;
    let live: RunInput["live"];
    let previousAutoTitle: string | undefined;
    let userNotes = "";
    let sharedMic: boolean | undefined;
    let from: NoteTranscript | undefined;
    const own = ownTemplates(o.templates as string | undefined);
    let template = templateOption(o.template as string | undefined, own);
    if (o.summaryOnly && !session) throw new Error("--summary-only needs --session.");
    if (session) {
      if (file || o.me || o.them) throw new Error("Use --session alone, without <file>/--me/--them.");
      const meta = readSession(session);
      if (o.summaryOnly) {
        const notePath = (o.out as string | undefined) ?? meta.note;
        if (!notePath) throw new Error(tr("This meeting has no notes yet: create them first."));
        from = shownTranscript(new NoteRepo().read(notePath));
        o.out = notePath;
        // Only for the note's "sources" line and the headphones warning: the audio is not read.
        for (const f of from.sources) tracks.push({ track: trackOfSource(f), file: f });
      } else if (meta.source) {
        tracks.push({ track: "mixed", file: path.join(session, meta.source) });
      } else {
        const files = sessionTrackFiles(session, log);
        tracks.push({ track: "me", file: files.me }, { track: "them", file: files.them });
        if (o.live !== false) {
          // Chunks made before the context was in the prompt are transcribed again with it (store.ts beforeContext).
          const stale = o.prompt !== false ? beforeContext((o.about as string | undefined) ?? meta.about) : undefined;
          const l = readLive(session, { stale });
          if (l.lines.some((x) => x.t === "chunk")) {
            live = l.tracks;
            log(`near-live: ${JSON.stringify(liveStats(l.lines))}`);
            for (const [track, lt] of Object.entries(l.tracks)) {
              if (lt.redo.length)
                log(
                  `near-live [${track}]: ${lt.redo.length} chunk(s) redone (${lt.stale} before the context): ${lt.redo.map((r) => `${r.start.toFixed(0)}–${r.end.toFixed(0)}s`).join(", ")}`,
                );
            }
          }
        }
      }
      sessionTerms = meta.terms;
      previousAutoTitle = meta.autoTitle;
      userNotes = readUserNotes(session);
      // The meeting's own choice. The CLI does not read folders.json: the app passes --template with the folder's.
      template ??= resolveTemplate([meta.template], own);
      title ??= meta.title;
      about ??= meta.about;
      heard = meta.heardTerms;
      sharedMic = meta.sharedMic;
    }
    if (o.me) tracks.push({ track: "me", file: o.me as string });
    if (o.them) tracks.push({ track: "them", file: o.them as string });
    if (file) {
      if (tracks.length) throw new Error("Use either <file> or --me/--them, not both.");
      tracks.push({ track: "mixed", file });
    }
    if (!tracks.length && !from) throw new Error("No input audio. Pass <file> or --me/--them.");

    const llmOn = o.llm !== false;
    const overrides: DeepPartial<Config> = {
      asr: {
        usePrompt: o.prompt !== false,
        ...(typeof o.promptText === "string" ? { promptText: o.promptText } : {}),
        ...(o.model ? { model: o.model as string } : {}),
        ...(o.engine ? { engine: o.engine as Config["asr"]["engine"] } : {}),
      },
      layers: {
        lexicon: o.lexicon !== false,
        refine: llmOn && o.refine !== false,
        summarize: llmOn && o.summary !== false,
      },
      ...datasetOverride(o),
      ...(typeof o.llm === "string" ? { llm: { provider: o.llm as Config["llm"]["provider"] } } : {}),
    };
    const base = loadConfig(o.config as string | undefined, overrides);
    const cfg = forMeetingLanguage(base, session ? sessionLanguage(readSession(session)) : base.asr.language);
    if (typeof o.llmModel === "string") {
      const choice = resolveLlm(cfg);
      if (!setChoiceModel(cfg, choice.kind, o.llmModel))
        throw new Error(
          tr("--llm-model only works with anthropic | openai | claude-code | cloud | custom; the LLM is {kind}", { kind: choice.kind }),
        );
    }
    // The meeting's terms: --topic picks tags ("core" included), else the session's own
    // terms, else "core"; --terms adds to either.
    const g = new GlossaryRepo(cfg.paths.glossaryFiles).load();
    const terms =
      sessionTerms && !topics.length
        ? orderTerms([...sessionTerms, ...(o.terms as string[])], g)
        : selectTerms(g, topics, o.terms as string[]);
    if (session) updateSession(session, { status: "processing", error: undefined });
    let report: Awaited<ReturnType<typeof runPipeline>>;
    try {
      const input: RunInput = {
        tracks,
        terms,
        title,
        about,
        heard,
        sharedMic,
        out:
          (o.out as string | undefined) ?? (session ? new NoteRepo(cfg.paths.outputDir).pathForSession(readSession(session)) : undefined),
        live,
        previousAutoTitle,
        userNotes: o.notes ? fs.readFileSync(o.notes as string, "utf8") : userNotes,
        template,
      };
      report = from
        ? await resummarizePipeline(cfg, input, from, log, emitterFromEnv())
        : await runPipeline(cfg, input, log, emitterFromEnv());
    } catch (e) {
      if (session) updateSession(session, { status: "failed", error: (e as Error).message });
      throw e;
    }
    if (session) {
      const meta = readSession(session);
      updateSession(session, {
        status: "done",
        note: report.note,
        autoTitle: report.autoTitle ?? undefined,
        ...(report.termHints
          ? {
              termHints: (() => {
                const all = mergeTermHints(meta.termHints, report.termHints);
                return all.length ? all : undefined;
              })(),
            }
          : {}),
      });
      // The user may have edited "Ghi chú của tôi" while this ran: the .md takes the notes as they are now
      // (the summary used the ones read at the start; "Tóm tắt lại" for the new ones).
      const notesNow = readUserNotes(session);
      if (!o.notes && notesNow !== userNotes) new NoteRepo().rewriteMarkdown(report.note, notesNow);
    }
    log(`timings: ${JSON.stringify(report.timings)}`);
    log(`corrections: ${JSON.stringify(report.corrections)}`);
    if (report.dataset) log(`dataset: ${report.dataset}`);
    console.log(report.note);
  });

program
  .command("summarize")
  .description("summary only, from a transcript that exists (gomnote-lab): no ASR, no note written; JSON on stdout")
  .requiredOption(
    "--transcript <file>",
    "note.json, or JSON { segments, speakers? } / an array of segments (start, end, text, track?, speaker?)",
  )
  .option("--notes <file>", "the user's notes (notes.md) for the summary")
  .option("--config <file>", "JSON config overrides (llm.summarySystem, llm.local.*, llm.summaryEffort…)")
  .option("--llm <provider>", "auto | anthropic | openai | local | claude-code | cloud (only from the app)")
  .option("--llm-model <id>", "model of the chosen API provider")
  .option("-o, --out <file>", "also write the JSON result here")
  .option("--trace", "with each LLM call: its system prompt, user message and reply")
  .option("--template <id>", `summary template (default general): ${TEMPLATE_IDS}`)
  .option("--templates <file>", "the user's own summary templates (templates.json), for --template")
  .action(
    async (o: {
      transcript: string;
      notes?: string;
      config?: string;
      llm?: string;
      llmModel?: string;
      out?: string;
      trace?: boolean;
      template?: string;
      templates?: string;
    }) => {
      const overrides: DeepPartial<Config> = o.llm ? { llm: { provider: o.llm as Config["llm"]["provider"] } } : {};
      const cfg = loadConfig(o.config, overrides);
      if (o.llmModel) {
        const choice = resolveLlm(cfg);
        if (!setChoiceModel(cfg, choice.kind, o.llmModel))
          throw new Error(
            tr("--llm-model only works with anthropic | openai | claude-code | cloud | custom; the LLM is {kind}", { kind: choice.kind }),
          );
      }
      const input = transcriptInput(JSON.parse(fs.readFileSync(o.transcript, "utf8")));
      const t0 = Date.now();
      const trace = summaryTrace(DEFAULT_DEPS, { texts: o.trace });
      const r = await summarizeTranscript(
        cfg,
        {
          ...input,
          userNotes: o.notes ? fs.readFileSync(o.notes, "utf8") : undefined,
          template: templateOption(o.template, ownTemplates(o.templates)),
        },
        log,
        trace.emit,
        trace.deps,
      );
      const end = (Date.now() - t0) / 1000;
      const out = { ...r, ...trace.finish(end), sec: end };
      log(`timings: ${JSON.stringify(r.timings)}`);
      if (o.out) fs.writeFileSync(o.out, JSON.stringify(out, null, 2));
      console.log(JSON.stringify(out));
      if (r.markdown === null) process.exit(2);
    },
  );

program
  .command("join")
  .description("Stitch crash-restart parts (me.opus, me.1.opus, …) of a session into me.joined.opus / them.joined.opus")
  .argument("<dir>", "recorder session folder")
  .action((dir: string) => {
    const files = sessionTrackFiles(dir, log);
    console.log(`${files.me}\n${files.them}`);
  });

program
  .command("export-audio")
  .description("a session's full recording as one file: me + them mixed to AAC (.m4a); an imported meeting's source file as is")
  .requiredOption("--session <dir>", "recorder session folder")
  .requiredOption("-o, --out <file>", "output file (.m4a; an imported meeting keeps its source format)")
  .action(async (o: { session: string; out: string }) => {
    const meta = readSession(o.session);
    const tracks = (["me", "them"] as const).map((t) => sessionAudioFile(o.session, t)).filter((f): f is string => !!f);
    const src = meta.source ? { source: path.join(o.session, meta.source) } : { tracks };
    const t0 = Date.now();
    const r = await exportMeetingAudio(src, o.out);
    log(
      `export-audio: ${o.out}${r.seconds !== null ? ` (${Math.round(r.seconds)}s of audio)` : " (source copied)"} in ${((Date.now() - t0) / 1000).toFixed(1)}s`,
    );
  });

program
  .command("import")
  .description("create a meeting from an existing audio file (shows in the app); then `run --session <dir>` or “Tạo ghi chú” in the app")
  .argument("<file>", "audio file (m4a, wav, mp3, …): one mixed track")
  .option("--title <title>", "meeting title")
  .option("--topic <tags>", 'glossary file tags, comma-separated: their terms (and "core") become the meeting\'s', list, [] as string[])
  .option("--config <file>", "JSON config overrides")
  .action(async (file: string, o: { title?: string; topic: string[]; config?: string }) => {
    const cfg = loadConfig(o.config);
    const pcm = await loadAudio(file); // also proves the file decodes before we create anything
    const dir = new SessionRepo(cfg.paths.recordingsDir).importFile(file, {
      durationSec: pcm.samples.length / pcm.sampleRate,
      language: cfg.asr.language,
      title: o.title,
      terms: selectTerms(new GlossaryRepo(cfg.paths.glossaryFiles).load(), o.topic),
    });
    console.log(dir);
  });

program
  .command("prompt")
  .description("print the tầng 1 sentence (whisper initial_prompt) the app builds for these tags (for gomnote-lab)")
  .option("--topic <tags>", "glossary tags, comma-separated ('all' for every term)", list, [] as string[])
  .option("--terms <terms>", "extra terms, comma-separated", list, [] as string[])
  .option("--about <text>", 'the meeting\'s context sentence ("{about}. Bàn về {terms}.")')
  .option("--config <file>", "JSON config overrides")
  .option("--json", "print { prompt, used, terms, tokens, budget, refineSystem, summarySystem } instead of the sentence")
  .option("--template <id>", `summarySystem of this summary template (default general): ${TEMPLATE_IDS}`)
  .option("--templates <file>", "the user's own summary templates (templates.json), for --template")
  .action(
    (o: { topic: string[]; terms: string[]; about?: string; config?: string; json?: boolean; template?: string; templates?: string }) => {
      const cfg = loadConfig(o.config);
      const r = appPrompt(
        cfg,
        selectTerms(new GlossaryRepo(cfg.paths.glossaryFiles).load(), o.topic, o.terms),
        o.about,
        [],
        templateOption(o.template, ownTemplates(o.templates)),
      );
      console.log(o.json ? JSON.stringify(r) : r.prompt);
    },
  );

program
  .command("live-terms")
  .description(
    "replay a transcript through the live term suggestions, as a user who uses every one shown; JSON { used, terms } (for gomnote-lab)",
  )
  .requiredOption("--transcript <file>", "note.json, or JSON [{s,e,t}] / {segments: [...]} (start/end/text or s/e/t)")
  .option("--topic <tags>", "glossary tags of the meeting (its starting terms), comma-separated", list, [] as string[])
  .option("--terms <terms>", "extra meeting terms, comma-separated", list, [] as string[])
  .option("--notes <file>", "the user's notes (counted from the start: an upper bound)")
  .option("--step <sec>", "meeting seconds between checks (the live transcript comes in 25–30 s chunks)", "30")
  .option("--config <file>", "JSON config overrides")
  .action((o: { transcript: string; topic: string[]; terms: string[]; notes?: string; step: string; config?: string }) => {
    const cfg = loadConfig(o.config);
    const repo = new GlossaryRepo(cfg.paths.glossaryFiles);
    const segments = readTranscriptFile(o.transcript);
    const r = simulateLiveTerms(
      {
        segments,
        notes: o.notes ? fs.readFileSync(o.notes, "utf8") : "",
        library: repo.terms(),
        lexicon: new LexiconRepo(cfg.paths.lexiconFiles).load(),
        meetingTerms: selectTerms(repo.load(), o.topic, o.terms),
        ignore: repo.ignored(),
      },
      { stepSec: Number(o.step) },
    );
    console.log(JSON.stringify(r));
  });

/** note.json, or JSON [{s,e,t}] / {segments: [...]} (start/end/text or s/e/t). */
function readTranscriptFile(file: string): Segment[] {
  const raw = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
  const list = (Array.isArray(raw) ? raw : ((raw as { segments?: unknown[] }).segments ?? [])) as Record<string, unknown>[];
  return list.map((x, n) => ({
    id: String(x.id ?? n),
    track: (x.track as Segment["track"]) ?? "mixed",
    start: Number(x.start ?? x.s ?? 0),
    end: Number(x.end ?? x.e ?? 0),
    text: String(x.text ?? x.t ?? ""),
  }));
}

program
  .command("live-context")
  .description(
    "guess the meeting's context from its first minutes (terms found in code + one LLM call) and print the whisper prompts it makes; JSON (for gomnote-lab)",
  )
  .requiredOption("--transcript <file>", "note.json, or JSON [{s,e,t}] / {segments: [...]} (the live transcript, before tầng 3)")
  .option("--at <sec>", "meeting seconds of transcript the guess reads", "240")
  .option(
    "--topic <tags>",
    'glossary file tags whose terms (and "core") the meeting starts with; none = no terms, like a new meeting in the app',
    list,
    [] as string[],
  )
  .option("--terms <terms>", "meeting terms, comma-separated", list, [] as string[])
  .option("--folder <name>", "the meeting's folder name", "")
  .option("--config <file>", "JSON config overrides")
  .option("--llm <provider>", "auto | anthropic | openai | local | claude-code | cloud (only from the app)")
  .option("--llm-model <id>", "model of the chosen API provider")
  .option("--no-llm", "terms only: no topic guess")
  .action(
    async (o: {
      transcript: string;
      at: string;
      topic: string[];
      terms: string[];
      folder: string;
      config?: string;
      llm?: string | false;
      llmModel?: string;
    }) => {
      const cfg = loadConfig(o.config, typeof o.llm === "string" ? { llm: { provider: o.llm as Config["llm"]["provider"] } } : {});
      const repo = new GlossaryRepo(cfg.paths.glossaryFiles);
      // A new meeting starts with no terms: only what --topic/--terms give, so the prompts match the app's.
      const meetingTerms = o.topic.length ? selectTerms(repo.load(), o.topic, o.terms) : o.terms;
      const segments = upTo(readTranscriptFile(o.transcript), Number(o.at));
      const said = saidTerms({
        segments,
        library: repo.terms(),
        lexicon: new LexiconRepo(cfg.paths.lexiconFiles).load(),
        meetingTerms,
        ignore: repo.ignored(),
      });
      // The meeting's terms by then (the ones heard are added live, app/live-terms.ts), prompts built like the app's
      // (sessionPrompt): no context = the template with them, a context = "{about}. Bàn về {heard terms}".
      const order = promptTermOrder(said, meetingTerms);
      const out: Record<string, unknown> = {
        at: Number(o.at),
        words: segments.reduce((n, s) => n + s.text.split(/\s+/).filter(Boolean).length, 0),
        said,
        prompts: {
          /** Before the guess (no context): the meeting's terms, heard ones first, in the glossary template. */
          heard: appPrompt(cfg, order).prompt,
        } as Record<string, unknown>,
      };
      if (o.llm !== false) {
        const choice = resolveLlm(cfg);
        if (typeof o.llmModel === "string") setChoiceModel(cfg, choice.kind, o.llmModel);
        const llm = createProvider(cfg, choice);
        if (!llm) throw new Error("live-context: no LLM (no API key, no local model); use --no-llm for terms only");
        try {
          await llm.start?.();
          const t0 = Date.now();
          const { guess, checked } = await guessContext(llm, { segments, said, folder: o.folder, profile: cfg.profile.about });
          Object.assign(out, { llm: llm.label, llmMs: Date.now() - t0, guess, checked });
          // Each usable guess, as the app would send it: heardTerms = the model's pick, then the terms heard (live-context.ts).
          const heard = [...checked.terms, ...said.map((x) => x.term)];
          (out.prompts as Record<string, unknown>).options = checked.options.map((c) => ({
            ...c,
            prompt: appPrompt(cfg, order, c.about, heard).prompt,
          }));
        } finally {
          await llm.stop?.();
        }
      }
      console.log(JSON.stringify(out));
    },
  );

program
  .command("config")
  .description("print the effective config (defaults + --config) as JSON (for gomnote-lab: what “như app” means)")
  .option("--config <file>", "JSON config overrides (the app's config.json)")
  .action((o: { config?: string }) => {
    console.log(JSON.stringify(loadConfig(o.config)));
  });

program
  .command("record")
  .description("record a session from audio-mock (files instead of devices): same recorder → opus → session path as the app")
  .requiredOption("--mock <spec>", "file (→ them) | me=<file>,them=<file> | <session folder> to replay")
  .option("--speed <x>", "1 = real time, 0 = as fast as possible", "0")
  .option("--title <title>", "meeting title")
  .option("--topic <tags>", "glossary file tags, comma-separated", list, [] as string[])
  .option("--config <file>", "JSON config overrides (paths.recordingsDir, or <PREFIX>_RECORDINGS_DIR)")
  .action(async (o: { mock: string; speed: string; title?: string; topic: string[]; config?: string }) => {
    const cfg = loadConfig(o.config);
    const dir = await recordMock(
      cfg.paths.recordingsDir,
      o.mock,
      {
        speed: Number(o.speed),
        language: cfg.asr.language,
        title: o.title,
        terms: selectTerms(new GlossaryRepo(cfg.paths.glossaryFiles).load(), o.topic),
      },
      log,
    );
    console.log(dir);
  });

program
  .command("live")
  .description("near-live worker for a recording in progress (started by the app): live.jsonl + JSON lines on stdout")
  .requiredOption("--session <dir>", "session folder being recorded")
  .option("--part <n>", "part being recorded (default: the last)")
  .option("--config <file>", "JSON config overrides")
  .option("--engine <id>", "ASR engine adapter, as for `run`")
  .action(async (o: { session: string; part?: string; config?: string; engine?: string }) => {
    const over: DeepPartial<Config> = o.engine ? { asr: { engine: o.engine as Config["asr"]["engine"] } } : {};
    const cfg = forMeetingLanguage(loadConfig(o.config, over), sessionLanguage(readSession(o.session)));
    const ac = new AbortController();
    for (const sig of ["SIGTERM", "SIGINT"] as const) process.once(sig, () => ac.abort());
    // The app closes our stdin when it goes away: never outlive it with whisper loaded.
    process.stdin.on("end", () => ac.abort());
    process.stdin.resume();
    await runLive(
      cfg,
      o.session,
      { part: o.part !== undefined ? Number(o.part) : undefined, ...cfg.live },
      (e) => process.stdout.write(`${JSON.stringify(e)}\n`),
      log,
      ac.signal,
    );
    process.exit(0);
  });

/** `models pull`: one stderr line per whole percent, so a 5 GB download shows it is moving. */
function progressLine(id: string): (done: number, total: number) => void {
  let last = -1;
  return (done, total) => {
    const pct = Math.floor((done / total) * 100);
    if (pct === last) return;
    last = pct;
    process.stderr.write(`\r${id}: ${pct}% (${(done / 1e9).toFixed(2)} / ${(total / 1e9).toFixed(2)} GB)${pct === 100 ? "\n" : ""}`);
  };
}

const models = program.command("models").description("Manage downloaded models");
models.command("list").action(() => {
  for (const m of MODELS) console.log(`${m.id.padEnd(16)} ${(m.bytes / 1e9).toFixed(2)} GB  ${m.license.padEnd(8)} ${m.source}`);
});
models
  .command("pull")
  .argument("<ids...>", "model ids (see `models list`)")
  .option("--config <file>", "JSON config overrides")
  .action(async (ids: string[], o: { config?: string }) => {
    const cfg = loadConfig(o.config);
    for (const id of ids) await pullModel(id, cfg.paths.modelsDir, { log, onProgress: progressLine(id) });
  });

// from:"node" — also when run by Electron's Node (ELECTRON_RUN_AS_NODE), where commander would otherwise assume a packaged app.
program.parseAsync(process.argv, { from: "node" }).catch((e: unknown) => {
  log(`error: ${(e as Error).message}`);
  process.exit(1);
});
