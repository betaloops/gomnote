/** Asking the LLM about one line (src/app/line-ask.ts): one at a time, and a local model never beside whisper. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { APP } from "../../src/core/app.js";
import { emptyStats } from "../../src/core/data.js";
import { defaultConfig } from "../../src/core/config.js";
import type { LLMProvider } from "../../src/core/llm.js";
import { NoteRepo } from "../../src/adapters/storage/notes.js";
import { writeSession } from "../../src/adapters/storage/sessions.js";
import { LineAssistant } from "../../src/app/line-ask.js";
import type { Store } from "../../src/app/store.js";
import { noteJson } from "../../src/domain/output/markdown.js";

const ID = "2026-12-20-1000";
const LINE = "- [ ] (Lan) Gửi báo giá [00:01:00]";
const AT = { line: 1, was: LINE };
const answer = { times: ["00:01:00"], reason: "r", verdict: "ok", owner: "Lan", text: "x" };

let tmp: string;
let state: { processing: unknown; recording: unknown; profileName: string };

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "line-ask-"));
  state = { processing: null, recording: null, profileName: "Alex" };
  const md = path.join(tmp, "n.md");
  const layers = { prompt: true, lexicon: true, refine: true, summary: true };
  const meta = { title: "T", date: new Date(0), durationSec: 90, sources: [], asrModel: "a", layers, promptTerms: [], warnings: [] };
  new NoteRepo().save(
    md,
    noteJson(meta, `## Việc cần làm\n${LINE}`, [{ id: "a", track: "me", start: 60, end: 65, text: "Lan gửi báo giá nhé." }]),
    "",
  );
  const dir = path.join(tmp, "rec", ID);
  fs.mkdirSync(dir, { recursive: true });
  writeSession(dir, {
    version: 1,
    app: APP.id,
    id: ID,
    createdAt: "2026-12-20T03:00:00.000Z",
    status: "done",
    terms: [],
    note: md,
    parts: [],
    warnings: [],
    align: { me: emptyStats(), them: emptyStats() },
  });
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** A model that answers when told to; stopping it fails the call, as killing llama-server does. */
function fake(remote: boolean) {
  const log: string[] = [];
  const calls: { answer: (v: object) => void; fail: (e: Error) => void }[] = [];
  const llm: LLMProvider = {
    name: "f",
    label: "f",
    start: async () => void log.push("start"),
    stop: async () => {
      log.push("stop");
      if (!remote) for (const c of calls) c.fail(new Error("killed"));
    },
    json: () => new Promise((ok, fail) => calls.push({ answer: (v) => ok(v as never), fail })),
    text: async () => "",
  };
  const lines = new LineAssistant({
    root: () => path.join(tmp, "rec"),
    store: { state } as unknown as Store,
    config: defaultConfig,
    env: () => ({}),
    llm: () => ({ llm, remote }),
  });
  const called = async (n: number) => {
    for (let i = 0; calls.length < n && i < 500; i++) await new Promise((r) => setTimeout(r, 1));
    if (calls.length < n) throw new Error("the model was not asked");
    return calls[n - 1]!;
  };
  return { lines, log, called };
}

it("answers with the transcript's sentence, named as in the window; a local model is unloaded after", async () => {
  const f = fake(false);
  const r = f.lines.ask(ID, AT, "check");
  const call = await f.called(1);
  expect(f.lines.holdsModel).toBe(true);
  call.answer(answer);
  expect(await r).toMatchObject({
    ok: true,
    proposal: { verdict: "same", evidence: [{ t: 60, who: "Alex", text: "Lan gửi báo giá nhé." }] },
  });
  expect(f.lines.holdsModel).toBe(false);
  expect(f.log.at(-1)).toBe("stop");
});

it("a recording that starts takes the RAM back, and the user is told", async () => {
  const f = fake(false);
  const r = f.lines.ask(ID, AT, "check");
  await f.called(1);
  await f.lines.release();
  expect(f.lines.holdsModel).toBe(false);
  expect(await r).toMatchObject({ ok: false, error: expect.stringMatching(/recording/) as string, canceled: false });
});

it("a model elsewhere is not stopped by a recording", async () => {
  const f = fake(true);
  const r = f.lines.ask(ID, AT, "check");
  const call = await f.called(1);
  expect(f.lines.holdsModel).toBe(false);
  await f.lines.release();
  call.answer(answer);
  expect((await r).ok).toBe(true);
});

it("a local model waits its turn: not while notes are made, nor while whisper transcribes a recording", async () => {
  state.processing = { id: "x" };
  expect(await fake(false).lines.ask(ID, AT, "check")).toMatchObject({ ok: false });
  state.processing = null;
  state.recording = { id: "x" };
  const f = fake(false);
  expect(await f.lines.ask(ID, AT, "check")).toMatchObject({ ok: false });
  expect(f.log).toEqual([]);
  const cloud = fake(true);
  const r = cloud.lines.ask(ID, AT, "check");
  (await cloud.called(1)).answer(answer);
  expect((await r).ok).toBe(true);
});

it("a new question ends the one before it; cancel says nothing", async () => {
  for (const remote of [false, true]) {
    const f = fake(remote);
    const first = f.lines.ask(ID, AT, "check");
    const one = await f.called(1);
    const second = f.lines.ask(ID, AT, "shorten");
    (await f.called(2)).answer({ text: "Gửi giá" });
    one.answer(answer);
    expect(await first).toMatchObject({ ok: false, canceled: true });
    expect(await second).toMatchObject({ ok: true, proposal: { verdict: "change", text: "(Lan) Gửi giá" } });
    const third = f.lines.ask(ID, AT, "check");
    const three = await f.called(3);
    await f.lines.cancel();
    three.answer(answer);
    expect(await third).toMatchObject({ ok: false, canceled: true });
  }
});

it("a line that is no longer there, or a model that fails: an error, nothing loaded for good", async () => {
  const f = fake(false);
  expect(await f.lines.ask(ID, { line: 1, was: "- [ ] khác" }, "check")).toMatchObject({ ok: false });
  expect(f.log).toEqual([]);
  const r = f.lines.ask(ID, AT, "check");
  (await f.called(1)).fail(new Error("boom\nstack"));
  expect(await r).toEqual({ ok: false, error: "boom" });
  expect(f.log.at(-1)).toBe("stop");
});
