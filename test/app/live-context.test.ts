import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LLMProvider } from "../../src/core/llm.js";
import type { Segment } from "../../src/core/types.js";
import type { AppState } from "../../src/electron/ipc/views.js";
import { GlossaryRepo } from "../../src/adapters/storage/glossary.js";
import { RecordingSession } from "../../src/adapters/recorder/session.js";
import { readSession } from "../../src/adapters/storage/sessions.js";
import { Store } from "../../src/app/store.js";
import { GUESS_AT_SEC as AT, GUESS_GAP_SEC, LiveContextGuesser, liveLlm } from "../../src/app/live-context.js";
import { defaultConfig } from "../../src/core/config.js";

const GUESS_AT_SEC = AT[0]!;

let tmp: string;
let files: string[];
let store: Store;
let rec: RecordingSession;
let replies: unknown[];
let asked: string[];
let enabled: "on" | "disabled" | "no-prompt";
let hasApi: boolean;
let applied = 0;

const seg = (start: number, text: string): Segment => ({ id: String(start), track: "them", start, end: start + 5, text });
const llm = (): LLMProvider => ({
  name: "fake",
  label: "fake",
  json: async (req) => {
    asked.push(req.user);
    systems.push(req.system);
    const r = replies.shift();
    if (r instanceof Error) throw r;
    return r as never;
  },
  text: async () => "",
});

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "live-context-"));
  files = [path.join(tmp, "glossary.json")];
  new GlossaryRepo(files).addTerm("Pipeline");
  rec = RecordingSession.create(path.join(tmp, "rec"), { terms: ["project", "team building"], fsync: false });
  store = new Store({
    recording: { id: rec.id, startedAt: 0, warnings: [], live: { mode: "near-live" } },
  } as unknown as AppState);
  replies = [];
  asked = [];
  enabled = "on";
  hasApi = true;
  applied = 0;
  notes = "";
  dismissed = [];
  templates = [];
  systems = [];
  suggested = 0;
});
afterEach(() => {
  rec.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

let templates: { id: string; name: string; hint: string }[] = [];
let systems: string[] = [];
let suggested = 0;
let notes = "";
let dismissed: string[] = [];

const guesser = () => {
  const g = new LiveContextGuesser({
    store,
    session: () => (store.state.recording ? rec : null),
    glossaryFiles: () => files,
    lexiconFiles: () => [],
    enabled: () => enabled,
    llm: () => (hasApi ? llm() : null),
    folder: () => "Vận hành",
    profile: () => "",
    notes: () => notes,
    dismissed: () => dismissed,
    applied: () => applied++,
    templates: () => templates,
    suggested: () => suggested++,
  });
  g.reset();
  return g;
};
const context = () => store.state.recording?.context;
/** The model's answer (ContextOutput) with these topics, best first. */
const reply = (topics: string[], terms: string[] = [], sure = true) => ({
  contexts: topics.map((topic, i) => ({ topic, score: 0.9 - i * 0.2 })),
  terms: terms.map((term) => ({ term, score: 0.8 })),
  sure,
});
/** Transcript up to `sec`, Pipeline said twice. */
const until = (sec: number) => [seg(10, "Pipeline giảm."), seg(20, "Pipeline tăng, project chạy."), seg(sec - 5, "tiếp nhé")];

describe("LiveContextGuesser", () => {
  it("waits for GUESS_AT_SEC, then uses the best guess at once and keeps the others to pick from; the heard terms first", async () => {
    const g = guesser();
    expect(context()).toEqual({ state: "waiting" });
    g.push(until(GUESS_AT_SEC - 30));
    await g.tryGuess();
    expect(asked).toEqual([]);
    replies.push(reply(["Review dự án cuối năm", "Kế hoạch quý tới"], ["Pipeline"]));
    g.push([seg(GUESS_AT_SEC, "ok")]);
    await g.tryGuess();
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("Pipeline | 2");
    expect(asked[0]).toContain("<folder>Vận hành</folder>");
    const meta = readSession(rec.dir);
    expect(meta.about).toBe("Cuộc họp review dự án cuối năm");
    expect(meta.aboutAuto).toBe(true);
    expect(meta.aboutOptions).toEqual([
      { about: "Cuộc họp review dự án cuối năm", score: 0.9 },
      { about: "Cuộc họp kế hoạch quý tới", score: 0.7 },
    ]);
    expect(meta.heardTerms).toEqual(["Pipeline", "project"]);
    expect(context()).toEqual({ state: "waiting", tries: 1 });
    expect(applied).toBe(1);
  });

  it("not picked: guesses again with more transcript at each of GUESS_AT_SEC, then stops with the best in use", async () => {
    const g = guesser();
    for (const [i, at] of AT.entries()) {
      replies.push(reply([`Review dự án lần ${"abcde"[i]}`]));
      g.push(i ? [seg(at, `đoạn ${i}`)] : until(at + 5));
      await g.tryGuess();
      g.push([seg(at + 10, "…")]); // not due yet
      await g.tryGuess();
      expect(asked).toHaveLength(i + 1);
      expect(readSession(rec.dir).about).toBe(`Cuộc họp review dự án lần ${"abcde"[i]}`);
    }
    expect(asked[0]).not.toContain("<previous>");
    expect(asked[1]).toContain("Pipeline giảm."); // the whole transcript, not only the new part
    expect(asked[1]).toContain("đoạn 1");
    expect(asked[1]).toContain("<previous>\nreview dự án lần a | 0.9\n</previous>");
    expect(context()).toEqual({ state: "done" });
    g.push([seg(AT.at(-1)! + 1000, "…")]);
    await g.tryGuess();
    expect(asked).toHaveLength(AT.length);
    expect(g.choose(0)).toEqual({ ok: true }); // still offered
  });

  it("the same best guess leaves the heard terms alone; an unsure or failed later guess keeps the options", async () => {
    const g = guesser();
    replies.push(reply(["Review dự án", "Kế hoạch quý"], ["Pipeline"]));
    g.push(until(AT[0]! + 5));
    await g.tryGuess();
    replies.push(reply(["review dự án", "Báo cáo tháng"], ["project"]));
    g.push([seg(AT[1]!, "…")]);
    await g.tryGuess();
    expect(rec.heardTerms).toEqual(["Pipeline", "project"]);
    const options = rec.aboutOptions;
    expect(options.map((o) => o.about)).toEqual(["Cuộc họp review dự án", "Cuộc họp báo cáo tháng"]);
    replies.push(reply([], [], false), new Error("503"));
    for (const at of [AT[2]!, AT[3]!]) {
      g.push([seg(at, "…")]);
      await g.tryGuess();
    }
    expect(asked).toHaveLength(4);
    expect(rec.about).toBe("Cuộc họp review dự án");
    expect(rec.aboutAuto).toBe(true);
    expect(rec.aboutOptions).toEqual(options);
    expect(context()).toEqual({ state: "waiting", tries: 4 });
  });

  it.each([0, -1])("picking %i (the one in use, or none) ends the guessing", async (index) => {
    const g = guesser();
    replies.push(reply(["Review dự án"]));
    g.push(until(AT[0]! + 5));
    await g.tryGuess();
    g.choose(index);
    expect(rec.aboutAuto).toBe(false);
    g.push([seg(AT[1]! + 5, "…")]);
    await g.tryGuess();
    expect(asked).toHaveLength(1);
    expect(context()).toEqual({ state: "done" });
  });

  it("a transcript that jumps past several times: the guesses stay GUESS_GAP_SEC apart", async () => {
    const g = guesser();
    replies.push(reply([], [], false), reply([], [], false));
    g.push(until(2000));
    await g.tryGuess();
    g.push([seg(2000 + GUESS_GAP_SEC - 10, "…")]);
    await g.tryGuess();
    expect(asked).toHaveLength(1);
    g.push([seg(2000 + GUESS_GAP_SEC, "…")]);
    await g.tryGuess();
    expect(asked).toHaveLength(2);
  });

  it("a resumed part waits for its own transcript, not the meeting's clock", async () => {
    rec.stop();
    rec = RecordingSession.resume(rec.dir);
    const g = guesser();
    g.push([seg(3000, "ok")]);
    await g.tryGuess();
    expect(asked).toEqual([]);
    replies.push(reply(["Review dự án"]));
    g.push([seg(3000 + AT[0]!, "ok")]);
    await g.tryGuess();
    expect(asked).toHaveLength(1);
  });

  it("the user's notes go with the transcript, and back a name in the topic; none typed: not mentioned", async () => {
    const g = guesser();
    replies.push(reply(["Demo cho Zentrix"]));
    g.push(until(AT[0]! + 5));
    await g.tryGuess();
    expect(asked[0]).not.toContain("<notes>");
    expect(systems[0]).not.toContain("<notes>");
    expect(rec.about).toBe(""); // Zentrix is neither said nor typed
    notes = "- demo cho Zentrix\n- hỏi giá";
    replies.push(reply(["Demo cho Zentrix"]));
    g.push([seg(AT[1]!, "…")]);
    await g.tryGuess();
    expect(asked[1]).toContain("<notes>\n- demo cho Zentrix\n- hỏi giá\n</notes>");
    expect(systems[1]).toContain("<notes>");
    expect(rec.about).toBe("Cuộc họp demo cho Zentrix");
  });

  it("a term the user said no to does not come back with a guess", async () => {
    dismissed = ["pipeline"];
    const g = guesser();
    replies.push(reply(["Review dự án"], ["Pipeline"]));
    g.push(until(AT[0]! + 5));
    await g.tryGuess();
    expect(asked[0]).not.toContain("Pipeline |");
    expect(rec.heardTerms).toEqual(["project"]);
  });

  it("the user picks another guess, or none; the options stay", async () => {
    const g = guesser();
    replies.push(reply(["Review dự án", "Kế hoạch quý tới"]));
    g.push(until(GUESS_AT_SEC + 5));
    await g.tryGuess();
    expect(g.choose(1)).toEqual({ ok: true });
    expect(readSession(rec.dir)).toMatchObject({ about: "Cuộc họp kế hoạch quý tới" });
    expect(readSession(rec.dir).aboutAuto).toBeUndefined();
    expect(applied).toBe(2);
    expect(g.choose(-1)).toEqual({ ok: true });
    expect(readSession(rec.dir).about).toBeUndefined();
    expect(readSession(rec.dir).aboutOptions).toHaveLength(2);
    expect(g.choose(5)).toEqual({ ok: false, error: "gone" });
  });

  it("unsure every time: gives up after the last guess", async () => {
    const g = guesser();
    for (const [i, at] of AT.entries()) {
      expect(context()).toEqual(i ? { state: "waiting", tries: i } : { state: "waiting" });
      replies.push(reply(["chào hỏi"], [], false));
      g.push(i ? [seg(at, "…")] : until(at + 5));
      await g.tryGuess();
    }
    expect(asked).toHaveLength(AT.length);
    expect(readSession(rec.dir).about).toBeUndefined();
    expect(context()).toEqual({ state: "off", reason: "gave-up" });
  });

  it("guessed in an earlier part: done; a pick made while the call is out wins over the reply", async () => {
    rec.setAbout(undefined, false, [{ about: "Cuộc họp tuần", score: 0.5 }]);
    guesser();
    expect(context()).toEqual({ state: "done" });
    rec.setAbout(undefined, false, []);
    const g = guesser();
    replies.push(reply(["Review dự án"]));
    g.push(until(GUESS_AT_SEC + 5));
    const call = g.tryGuess();
    g.choose(-1);
    await call;
    expect(readSession(rec.dir).about).toBeUndefined();
  });

  it("off without an API model, or when no prompt is sent; a context already there is kept", async () => {
    hasApi = false;
    const g = guesser();
    expect(context()).toEqual({ state: "off", reason: "no-api" }); // from the start, not after four minutes
    g.push(until(GUESS_AT_SEC + 5));
    await g.tryGuess();
    expect(context()).toEqual({ state: "off", reason: "no-api" });
    const later = guesser();
    hasApi = true; // another model chosen during the meeting
    replies.push(reply(["Review dự án"]));
    later.push(until(GUESS_AT_SEC + 5));
    await later.tryGuess();
    expect(asked).toHaveLength(1);
    rec.setAbout(undefined, false, []);
    enabled = "no-prompt";
    guesser();
    expect(context()).toEqual({ state: "off", reason: "no-prompt" });
    rec.setAbout("Cuộc họp tuần", true);
    guesser();
    expect(context()).toEqual({ state: "done" });
  });

  it("a failed call is retried later, the recording goes on", async () => {
    const g = guesser();
    replies.push(new Error("503"));
    g.push(until(GUESS_AT_SEC + 5));
    await g.tryGuess();
    expect(context()).toEqual({ state: "waiting", tries: 1 });
    replies.push(reply(["Review dự án"]));
    g.push([seg(AT[1]!, "…")]);
    await g.tryGuess();
    expect(readSession(rec.dir).about).toBe("Cuộc họp review dự án");
  });
});

describe("liveLlm", () => {
  it("only the chosen model, and only off this computer: with the local one nothing is sent, whatever keys are saved", () => {
    const cfg = defaultConfig();
    cfg.llm.provider = "local";
    expect(liveLlm(cfg, {})).toBeNull();
    expect(liveLlm(cfg, { ANTHROPIC_API_KEY: "k", OPENAI_API_KEY: "k" })).toBeNull();
    cfg.llm.provider = "custom";
    cfg.llm.custom = { ...cfg.llm.custom, baseUrl: "http://localhost:11434/v1", model: "m" };
    expect(liveLlm(cfg, { ANTHROPIC_API_KEY: "k" })).toBeNull();
    cfg.llm.provider = "anthropic";
    expect(liveLlm(cfg, { ANTHROPIC_API_KEY: "k" })?.name).toBe("anthropic");
    cfg.llm.provider = "openai";
    expect(liveLlm(cfg, { OPENAI_API_KEY: "k" })?.name).toBe("openai");
  });
});

describe("LiveContextGuesser: summary template", () => {
  const list = [
    { id: "general", name: "General", hint: "Any meeting." },
    { id: "daily", name: "Daily stand-up", hint: "Each person: done, next, blocked." },
    { id: "review", name: "Review", hint: "Reviewing work." },
  ];

  it("the same call also picks a template from the list; it is suggested, never applied", async () => {
    templates = list;
    const g = guesser();
    replies.push({ ...reply(["Review dự án"]), template: "daily" });
    g.push(until(GUESS_AT_SEC + 5));
    await g.tryGuess();
    expect(asked[0]).toContain("<templates>\ndaily | Daily stand-up | Each person: done, next, blocked.\nreview |");
    expect(asked[0]).not.toContain("general |");
    expect(systems[0]).toContain("template: id của mẫu");
    const meta = readSession(rec.dir);
    expect(meta.templateSuggest).toEqual({ id: "daily", from: "context" });
    expect(meta.template).toBeUndefined();
    expect(suggested).toBe(1);
  });

  it("an id not in the list, or a meeting that already has a template or a suggestion: nothing suggested", async () => {
    templates = list;
    replies.push({ ...reply(["Review dự án"]), template: "nope" });
    const g = guesser();
    g.push(until(GUESS_AT_SEC + 5));
    await g.tryGuess();
    expect(readSession(rec.dir).templateSuggest).toBeUndefined();

    rec.setAbout(undefined, false, []);
    rec.setTemplate("review");
    replies.push(reply(["Review dự án"]));
    const g2 = guesser();
    g2.push(until(GUESS_AT_SEC + 5));
    await g2.tryGuess();
    expect(asked[1]).not.toContain("<templates>");
    expect(systems[1]).not.toContain("template: id của mẫu");
  });

  it("no list (gomnote-lab): the prompt is the one without templates", async () => {
    const g = guesser();
    replies.push(reply(["Review dự án"]));
    g.push(until(GUESS_AT_SEC + 5));
    await g.tryGuess();
    expect(asked[0]).not.toContain("<templates>");
    expect(systems[0]).not.toContain("template");
  });
});
