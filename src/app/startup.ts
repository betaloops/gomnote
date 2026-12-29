/**
 * What the app does with its data when it starts, before any recording (while recording, session.json
 * belongs to the recorder). Each step logs what it changed and never stops the start: a step that fails
 * is logged and skipped.
 */
import fs from "node:fs";
import type { Config } from "../core/config.js";
import { closeOpenParts } from "../adapters/recorder/join.js";
import { GlossaryRepo } from "../adapters/storage/glossary.js";
import { readSession, updateSession, SessionRepo } from "../adapters/storage/sessions.js";
import { relinkNotes } from "./meetings.js";
import { appProvider, writeProvider } from "./settings.js";

type Log = (m: string) => void;

function step(log: Log, what: string, f: () => void): void {
  try {
    f();
  } catch (e) {
    log(`${what}: ${(e as Error).message}`);
  }
}

/**
 * Before the windows: starter terms into the user's (still missing) glossary, and the LLM provider the app
 * shows. `writable` false (dev runs without their own home) leaves the user's files alone.
 */
export function prepareData(cfg: Config, o: { configFile: string; writable: boolean; log: Log }): void {
  if (o.writable) {
    step(o.log, "glossary: starter not written", () => {
      if (new GlossaryRepo(cfg.paths.glossaryFiles).ensureStarter(cfg.paths.glossaryStarter)) o.log("glossary: starter terms written");
    });
  }
  // The app has no "auto" LLM: on first launch, and when config.json says `auto`, it becomes `local`,
  // written to config.json because the CLI reads the provider from there (its own default is auto).
  if (cfg.llm.provider === "auto") {
    cfg.llm.provider = appProvider(cfg.llm.provider);
    if (o.writable) step(o.log, "config: provider not written", () => writeProvider(o.configFile, cfg.llm.provider));
  }
}

/** Meetings from before `uid` get one; those whose notes folder was moved are pointed at the new one. */
export function migrateMeetings(cfg: Config, log: Log): void {
  const root = cfg.paths.recordingsDir;
  step(log, "meeting uids", () => {
    const n = new SessionRepo(root).addMissingUids();
    if (n) log(`gave ${n} meeting(s) a uid`);
  });
  step(log, "relink notes", () => {
    const relinked = relinkNotes(root, cfg.paths.outputDir);
    if (relinked) log(`relinked ${relinked} note(s) to ${cfg.paths.outputDir}: the notes folder was moved`);
  });
}

/**
 * A note being made when the app quit: the CLI marked the session "processing" and died with
 * the app, so nothing will ever finish it (it then showed "đang tạo" forever, with the
 * "Tóm tắt lại" button hidden). At startup nothing is processing yet: put such sessions back.
 * The previous note is intact (the pipeline writes it only at the end), so a session that had
 * one is "done" again; the user can run it again.
 */
export function recoverInterrupted(root: string, log: Log): void {
  for (const { dir, meta } of new SessionRepo(root).list().filter((s) => s.meta.status === "processing")) {
    const hadNote = !!meta.note && fs.existsSync(meta.note);
    updateSession(dir, { status: hadNote ? "done" : "stopped", error: undefined });
    log(`recovered ${meta.id}: was "processing" at startup (app quit mid-run) → ${hadNote ? "done" : "stopped"}`);
  }
}

/** Sessions still "recording" at startup: the app crashed or quit while recording. The user decides each. */
export function crashedSessions(root: string): { dir: string; id: string; title: string }[] {
  return new SessionRepo(root)
    .list()
    .filter((s) => s.meta.status === "recording")
    .map(({ dir, meta }) => ({ dir, id: meta.id, title: meta.title || meta.id }));
}

/** A crashed session the user does not continue: stopped, with what was recorded (`process`: notes made now). */
export function closeCrashed(s: { dir: string; id: string }, o: { process: boolean; enqueue: (id: string) => void }): void {
  updateSession(s.dir, { status: "stopped", parts: closeOpenParts(s.dir, readSession(s.dir).parts) });
  if (o.process) o.enqueue(s.id);
}
