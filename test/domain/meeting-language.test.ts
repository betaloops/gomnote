/** The meeting's language: forced per meeting; an English one runs without the layers made for Vietnamese speech. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MODELS } from "../../src/adapters/models/registry.js";
import { RecordingSession } from "../../src/adapters/recorder/session.js";
import { readSession } from "../../src/adapters/storage/sessions.js";
import { speechModels } from "../../src/app/model-picks.js";
import { MEETING_LANGUAGES } from "../../src/core/asr.js";
import { loadConfig } from "../../src/core/config.js";
import { forMeetingLanguage, sessionLanguage } from "../../src/domain/lang/meeting-language.js";
import { contextBlock } from "../../src/domain/prompts/context.js";
import { sessionPrompt } from "../../src/pipeline/stages/prompt.js";

let tmp: string;
beforeEach(() => (tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gn-lang-"))));
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("forMeetingLanguage", () => {
  it("Vietnamese is the config as it is", () => {
    const cfg = loadConfig();
    expect(forMeetingLanguage(cfg)).toBe(cfg);
    expect(forMeetingLanguage(cfg, "vi")).toBe(cfg);
  });

  it("English: forced on the engines, Vietnamese layers off, the given config untouched", () => {
    const cfg = loadConfig();
    const en = forMeetingLanguage(cfg, "en");
    expect(en.asr.language).toBe("en");
    expect(en.asr.soniox.languageHints).toEqual(["en"]);
    expect(en.layers).toEqual({ ...cfg.layers, lexicon: false });
    expect([en.live.termHints, en.live.autoContext, en.llm.termHints]).toEqual([false, false, false]);
    expect(cfg.asr.language).toBe("vi");
    expect(cfg.layers.lexicon).toBe(true);
  });

  it("a meeting keeps its language whatever the setting says now", () => {
    const now = loadConfig(undefined, { asr: { language: "en" } });
    expect(sessionLanguage({})).toBe("vi"); // recorded before the choice existed
    const old = forMeetingLanguage(now, sessionLanguage({}));
    expect(old.asr.language).toBe("vi");
    expect(old.layers.lexicon).toBe(true);
    const rec = RecordingSession.create(tmp, { terms: [], language: "en", fsync: false });
    rec.stop();
    expect(sessionLanguage(readSession(rec.dir))).toBe("en");
  });
});

describe("English meeting prompts", () => {
  it("tầng 1 is an English sentence, without the Vietnamese context", () => {
    const cfg = loadConfig(undefined, { asr: { language: "en" } });
    expect(sessionPrompt(cfg, ["KPI", "budget"], "Cuộc họp tiến độ dự án").prompt).toBe("A meeting about KPI and budget.");
    expect(sessionPrompt(cfg, []).prompt).toBe("");
    expect(sessionPrompt(loadConfig(), ["KPI", "budget"]).prompt).toContain("KPI và budget");
  });

  it("the LLM is told the transcript is English; nothing is added for Vietnamese", () => {
    expect(contextBlock({ language: "vi" })).toBe("");
    expect(contextBlock({ language: "en" })).toContain("transcript là tiếng Anh");
  });
});

describe("speechModels", () => {
  it("every whisper model has a line, one of them recommended per language", () => {
    const whisper = MODELS.filter((m) => m.kind === "whisper").map((m) => m.id);
    for (const l of MEETING_LANGUAGES) {
      const notes = speechModels(l, { realtime: true, useGlossary: false });
      expect(Object.keys(notes).sort()).toEqual([...whisper, "soniox", "max", "fast"].sort());
      expect(whisper.filter((id) => notes[id]?.recommended)).toHaveLength(1);
    }
  });
});
