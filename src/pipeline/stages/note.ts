/**
 * The last stages: carry the user's ticks over, make this run a version of the note, write .md + .note.json +
 * .run.json. They read the previous note now, not at start: ticks and choices made while this ran count too.
 */
import fs from "node:fs";
import path from "node:path";
import { lang, t as tr } from "../../core/i18n/index.js";
import {
  activeSummaryIndex,
  addSummaryVersion,
  noteJson,
  renderNote,
  summaryVersions,
  versionTemplate,
  type NoteMeta,
} from "../../domain/output/markdown.js";
import { NoteRepo } from "../../adapters/storage/notes.js";
import { carryTodos } from "../../domain/output/todos.js";
import type { RunContext } from "../stage.js";

const notes = new NoteRepo();

/** Re-running a meeting ("Tóm tắt lại"): action items the user ticked stay ticked when the new summary has the same item. */
export function carryTicksStage(ctx: RunContext): void {
  if (!ctx.summary) return;
  const c = carryTodos(previousSummary(ctx.out), ctx.summary);
  ctx.summary = c.summary;
  if (c.checked) ctx.log(`todos: kept ${c.kept}/${c.checked} ticks`);
  if (c.lost) {
    ctx.warnings.push(
      tr("Summarized again: kept {kept}/{checked} ticked items; {lost} items were reworded and lost their tick, please tick them again.", {
        kept: c.kept,
        checked: c.checked,
        lost: c.lost,
      }),
    );
  }
}

/**
 * Every run is a version of the note: summary AND transcript ("Tóm tắt lại" with another model keeps the
 * earlier one to switch back to; the same model replaces its own, unless the user edited it). Writes the note files.
 */
export function writeNoteStage(ctx: RunContext): void {
  const { cfg, input, out } = ctx;
  const prevNote = notes.tryRead(out);
  const prevVersions = prevNote ? summaryVersions(prevNote) : [];
  const prevShown = prevNote ? prevVersions[activeSummaryIndex(prevNote)] : undefined;
  const newTemplate = versionTemplate({ template: input.template?.id });
  if (!ctx.summary && prevVersions.some((v) => v.summary !== null)) {
    // Keep the title the meeting had instead of falling back to "Cuộc họp <date>".
    ctx.autoTitle = prevShown?.title ?? input.previousAutoTitle ?? null;
    ctx.warnings.push(tr("This run did not produce a summary. Earlier summaries are still there: pick one in the “Version” row above."));
  }

  if (ctx.summary && prevVersions.some((v) => v.edited && v.llmModel === (ctx.llmLabel ?? null) && versionTemplate(v) === newTemplate)) {
    ctx.warnings.push(tr("The summary you edited is still there: pick it in the “Version” row above."));
  }

  // Nobody on the computer's side (a meeting in one room), or no echo found: nothing to say.
  if (input.tracks.some((x) => x.track === "me") && ctx.segments.some((s) => s.track !== "me")) {
    if (ctx.echo === "removed")
      ctx.warnings.push(
        tr("The mic also picked up your speakers: their sound was removed before transcribing. With headphones the transcript is better."),
      );
    else if (!ctx.echo)
      ctx.warnings.push(tr("Without headphones the mic also picks up the speakers: the “Me” track may contain other people’s voices."));
  }
  if (!ctx.segments.length) ctx.warnings.push(tr("No speech was recognized."));

  // A title the user gave always wins; the model's title only fills an unnamed meeting.
  const title =
    input.title || ctx.autoTitle || tr("Meeting {date}", { date: ctx.started.toLocaleString(lang() === "vi" ? "vi-VN" : "en-US") });
  const meta: NoteMeta = {
    title,
    date: ctx.started,
    durationSec: ctx.durationSec,
    sources: input.tracks.map((x) => path.resolve(x.file)),
    asrModel: ctx.asrLabel,
    layers: {
      prompt: ctx.promptSent,
      lexicon: cfg.layers.lexicon,
      refine: ctx.refineOn,
      summary: ctx.summary !== null,
      ...(ctx.echo ? { echo: ctx.echo } : {}),
    },
    promptTerms: ctx.promptSent ? ctx.used : [],
    llmModel: ctx.llmLabel,
    warnings: ctx.warnings,
    speakers: ctx.speakers,
    myNotes: input.userNotes,
  };
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, renderNote(meta, ctx.summary, ctx.segments));
  // Same note as structured data, for the app UI (no markdown parsing of the transcript).
  const json = noteJson(meta, ctx.summary, ctx.segments);
  const added = addSummaryVersion(prevVersions, {
    id: ctx.versionId,
    llmModel: json.llmModel,
    createdAt: new Date().toISOString(),
    summary: ctx.summary,
    title: ctx.summary ? ctx.autoTitle : null,
    segments: json.segments,
    speakers: json.speakers,
    asrModel: json.asrModel,
    warnings: json.warnings,
    layers: json.layers,
    clips: ctx.clips,
    terms: ctx.sessionTerms,
    ...(ctx.summary && input.template ? { template: input.template.id, templateName: input.template.name } : {}),
  });
  json.summaries = added.summaries;
  json.activeSummary = added.active;
  if (added.summaries.length > 1)
    ctx.log(
      `note: ${added.summaries.length} versions (${added.summaries.map((v) => `${v.llmModel ?? "?"}/${versionTemplate(v)}`).join(", ")})`,
    );
  notes.writeJson(out, json);
  // A summary-only run shares its transcript's samples: a folder a kept version still uses stays.
  for (const v of added.dropped) if (!added.summaries.some((k) => k.clips === v.clips)) notes.removeClips(out, v);
}

/** Summary of the note about to be overwritten (note.json, or the .md of older notes), if any. */
function previousSummary(mdPath: string): string | null {
  const j = notes.tryRead(mdPath);
  if (j) return j.summary;
  try {
    const md = fs.readFileSync(mdPath, "utf8");
    const cut = md.indexOf("\n## Transcript");
    return cut >= 0 ? md.slice(0, cut) : md;
  } catch {
    return null;
  }
}
