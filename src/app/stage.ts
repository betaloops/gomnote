/**
 * What the app shows while a meeting's notes are being made: one pipeline event
 * (pipeline-events.ts, read from the CLI's events channel) → a short line in the UI language.
 * Pure (no Electron), so it is tested; electron/main.ts only feeds it events.
 */
import { t } from "../core/i18n/index.js";
import type { PipelineEvent } from "../core/pipeline-events.js";
import type { ProcessingPhase, ProcessingStep } from "../electron/ipc/views.js";

/** Which model the step runs on (the UI names it under the progress line); null = keep the current one. */
export function stagePhase(e: PipelineEvent): ProcessingPhase | null {
  switch (e.t) {
    case "echo":
      return "echo";
    case "asr":
    case "transcribe":
      return "asr";
    case "speakers":
      return "speakers";
    case "lexicon":
      return "lexicon";
    case "refine":
    case "llm-load":
    case "summary":
      return "llm";
    case "note":
      return "note";
    default:
      return null;
  }
}

/** null: the event changes nothing on screen (keep the current line). */
export function stageLabel(e: PipelineEvent): string | null {
  switch (e.t) {
    case "echo":
      return e.total
        ? t("Removing the sound of the speakers from the mic · {done}/{total} minutes", { done: e.done, total: e.total })
        : t("Checking the mic for the sound of the speakers…");
    case "asr":
      return e.cloud ? t("Connecting to {name}…", { name: e.name }) : t("Loading the speech recognition model…");
    case "transcribe": {
      const who = e.track === "me" ? t("Me") : e.track === "them" ? t("Them") : "";
      return t("Transcribing {who} · {done}/{total}", { who, done: e.done, total: e.total });
    }
    case "speakers":
      return t("Identifying speakers…");
    case "lexicon":
      return t("Fixing terms…");
    case "refine":
      return t("Proofreading terms · {done}/{total} passages", { done: e.done, total: e.total });
    case "llm-load":
      return t("Loading the language model…");
    case "note":
      return t("Saving the notes…");
    case "summary":
      switch (e.step) {
        case "generate":
          return t("Writing the summary…");
        case "part":
          return t("Writing the summary · part {done}/{total}", { done: e.done ?? 0, total: e.total ?? 0 });
        case "combine":
          return t("Writing the summary · merging parts…");
        case "outline":
          return t("Writing the summary · outlining…");
        case "from-outline":
          return t("Writing the summary · writing from the outline…");
        case "missing-topic":
          return t("Writing the summary · adding missing topics…");
        default:
          return null;
      }
    default:
      return null;
  }
}

/** The step an event belongs to: its key, title and progress. null = not a step (hello). */
export function stepOf(e: PipelineEvent): Pick<ProcessingStep, "key" | "title" | "detail"> | null {
  switch (e.t) {
    case "echo":
      return {
        key: "echo",
        title: e.total ? t("Remove the sound of the speakers from the mic") : t("Check the mic for the sound of the speakers"),
        detail: e.total ? t("{done}/{total} minutes", { done: e.done, total: e.total }) : undefined,
      };
    case "asr":
      return {
        key: "asr",
        title: e.cloud ? t("Connect to {name}", { name: e.name }) : t("Load the speech recognition model"),
        detail: e.cloud ? undefined : e.name,
      };
    case "transcribe": {
      const title = e.track === "me" ? t("Transcribe Me") : e.track === "them" ? t("Transcribe Them") : t("Transcribe the recording");
      return {
        key: `transcribe-${e.track}`,
        title,
        detail: e.total ? t("{done}/{total} chunks", { done: e.done, total: e.total }) : undefined,
      };
    }
    case "speakers":
      return { key: "speakers", title: t("Identify speakers") };
    case "lexicon":
      return { key: "lexicon", title: t("Fix terms from the glossary") };
    case "llm-load":
      return { key: "llm-load", title: t("Load the language model") };
    case "refine":
      return {
        key: "refine",
        title: t("Proofread terms"),
        detail: e.total ? t("{done}/{total} passages", { done: e.done, total: e.total }) : undefined,
      };
    case "summary":
      return { key: "summary", title: t("Write the summary"), detail: summaryDetail(e) };
    case "note":
      return { key: "note", title: t("Save the notes") };
    default:
      return null;
  }
}

function summaryDetail(e: Extract<PipelineEvent, { t: "summary" }>): string | undefined {
  switch (e.step) {
    case "part":
      return t("part {done}/{total}", { done: e.done ?? 0, total: e.total ?? 0 });
    case "combine":
      return t("merging parts");
    case "outline":
      return t("outlining");
    case "from-outline":
      return t("writing from the outline");
    case "missing-topic":
      return t("adding missing topics");
    default:
      return undefined;
  }
}

/**
 * One event into the step list (in place): the same step again updates its progress; a new one ends the
 * step running before it (steps run one after the other, runner.ts) and starts. Returns whether anything changed.
 */
export function applyStep(steps: ProcessingStep[], e: PipelineEvent, now: number): boolean {
  const s = stepOf(e);
  if (!s) return false;
  const last = steps.at(-1);
  if (last?.key === s.key && last.state === "running") {
    // A summary sub-step without its own progress ("generate") keeps the last one shown.
    if (s.detail !== undefined || e.t !== "summary") last.detail = s.detail;
    last.title = s.title;
    return true;
  }
  if (last?.state === "running") {
    last.state = "done";
    last.endedAt = now;
  }
  const same = steps.find((x) => x.key === s.key);
  if (same) {
    // Back to a step already done (rare: a summary retried after term hints): it runs again.
    same.state = "running";
    same.detail = s.detail;
    delete same.endedAt;
    steps.splice(steps.indexOf(same), 1);
    steps.push(same);
    return true;
  }
  steps.push({ ...s, state: "running", startedAt: now });
  return true;
}

/** The run is over: the step still running ends done, or failed. */
export function finishSteps(steps: ProcessingStep[], ok: boolean, now: number): void {
  const last = steps.at(-1);
  if (last?.state !== "running") return;
  last.state = ok ? "done" : "failed";
  last.endedAt = now;
}
