import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../../src/core/config.js";
import { resolveLlm } from "../../src/adapters/llm/index.js";
import type { LLMProvider } from "../../src/core/llm.js";
import {
  PART_SYSTEM,
  summarize,
  OUTLINE_SYSTEM,
  SUMMARY_SYSTEM,
  summarize as summarize2,
  missingTopics,
  parseTopics,
  markedLines,
  missingMarked,
  restoreMarked,
  notesBlock,
  NOTES_REMINDER,
  summarySystem,
} from "../../src/domain/summarize/summarize.js";
import type { Segment } from "../../src/core/types.js";
import { addTopic, items, type MeetingNote } from "../../src/domain/summarize/note.js";

/** A writing pass reply: nothing to do, one topic with one point. */
const NOTE = { title: "", todos: [], sections: [{ heading: "Tóm tắt", points: [{ text: "ok", time: "" }] }] };

describe("resolveLlm", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "llm-"));
  const cfg = defaultConfig();
  cfg.paths.modelsDir = tmp;
  cfg.paths.llamaServer = path.join(tmp, "llama-server");

  it("auto: API key wins", () => {
    expect(resolveLlm(cfg, { ANTHROPIC_API_KEY: "k" }).kind).toBe("anthropic");
  });
  it("auto: nothing installed → none, with the reason", () => {
    const r = resolveLlm(cfg, {});
    expect(r.kind).toBe("none");
    expect(r.kind === "none" && r.reason).toMatch(/setup:llama/);
  });
  it("auto: local when server and model exist", () => {
    fs.writeFileSync(cfg.paths.llamaServer, "");
    fs.writeFileSync(path.join(tmp, "Qwen3.5-9B-Q4_K_M.gguf"), "");
    expect(resolveLlm(cfg, {})).toMatchObject({ kind: "local", label: "local:qwen3.5-9b" });
  });
  it("auto: first API with a key, in order anthropic → openai", () => {
    expect(resolveLlm(cfg, { OPENAI_API_KEY: "o" })).toEqual({ kind: "openai", label: "gpt-6.2-sol" });
    expect(resolveLlm(cfg, { OPENAI_API_KEY: "o", ANTHROPIC_API_KEY: "a" }).kind).toBe("anthropic");
  });
  it("explicit openai: the configured model; no key → none (transcript survives)", () => {
    const c = { ...cfg, llm: { ...cfg.llm, provider: "openai" as const, openai: { ...cfg.llm.openai, model: "gpt-6-luna" } } };
    expect(resolveLlm(c, { OPENAI_API_KEY: "o", ANTHROPIC_API_KEY: "a" })).toEqual({ kind: "openai", label: "gpt-6-luna" });
    expect(resolveLlm(c, { ANTHROPIC_API_KEY: "a" })).toEqual({ kind: "none", reason: "OPENAI_API_KEY is not set" });
  });
  it("explicit local with nothing installed → none, with the reason (transcript survives)", () => {
    const c = { ...cfg, paths: { ...cfg.paths, llamaServer: "/nonexistent" }, llm: { ...cfg.llm, provider: "local" as const } };
    expect(resolveLlm(c, {})).toEqual({ kind: "none", reason: expect.stringMatching(/setup:llama/) });
    fs.mkdirSync(path.join(tmp, "empty"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "llama"), "");
    const noModel = { ...c, paths: { ...c.paths, llamaServer: path.join(tmp, "llama"), modelsDir: path.join(tmp, "empty") } };
    expect(resolveLlm(noModel, {})).toEqual({ kind: "none", reason: "the model Qwen3.5 9B is not downloaded" });
  });
});

describe("summarize on a small context", () => {
  const segs: Segment[] = Array.from({ length: 30 }, (_, i) => ({
    id: `s${i}`,
    track: "me",
    start: i * 10,
    end: i * 10 + 9,
    text: `đoạn số ${i} nói về project và SLA`,
  }));
  const fake = (maxInputTokens?: number) => {
    const calls: { system: string; user: string }[] = [];
    const p: LLMProvider = {
      name: "fake",
      label: "fake",
      maxInputTokens,
      countTokens: async (t) => Math.ceil(t.length / 4),
      json: (async (r) => {
        calls.push(r);
        return NOTE;
      }) as LLMProvider["json"],
      text: async (r) => {
        calls.push(r);
        return `- ghi chú ${calls.length}`;
      },
    };
    return { p, calls };
  };

  it("one call when it fits", async () => {
    const { p, calls } = fake(100_000);
    await summarize(segs, p, "high");
    expect(calls.length).toBe(1);
  });
  it("parts, then one combining call, covering every segment once", async () => {
    const { p, calls } = fake(800);
    expect(await summarize(segs, p, "high")).toMatchObject({
      title: null,
      markdown: "## Việc cần làm\n- Không có việc cụ thể.\n\n## Tóm tắt\n- ok",
    });
    const parts = calls.filter((c) => c.system === PART_SYSTEM);
    expect(parts.length).toBeGreaterThan(1);
    expect(calls.length).toBe(parts.length + 1);
    for (const c of parts) expect(Math.ceil(c.user.length / 4)).toBeLessThan(800);
    const seen = parts.flatMap((c) => [...c.user.matchAll(/đoạn số (\d+)/g)].map((m) => Number(m[1])));
    expect(seen).toEqual(segs.map((_, i) => i));
    expect(calls.at(-1)!.user).toContain("<notes>");
  });
});

describe("summarize, two passes", () => {
  const seg = (i: number) => ({ id: String(i), track: "them" as const, start: i * 10, end: i * 10 + 5, text: `đoạn ${i}` });
  const provider = (maxInputTokens?: number) => {
    const calls: { system: string; user: string; effort: string }[] = [];
    const p: LLMProvider = {
      name: "local",
      label: "fake",
      maxInputTokens,
      countTokens: async (t) => Math.ceil(t.length / 4),
      json: (async (r) => {
        calls.push(r);
        return { title: "A: b", todos: [{ owner: "", task: "x", time: "" }], sections: [] };
      }) as LLMProvider["json"],
      text: async (r) => {
        calls.push(r);
        return "### [00:00:00–00:00:20] Chủ đề A\n- ý";
      },
    };
    return { p, calls };
  };
  it("outline first, then the note from transcript + outline", async () => {
    const { p, calls } = provider(100_000);
    const r = await summarize2([seg(0), seg(1)], p, "high", () => {}, { outline: true, outlineEffort: "medium" });
    expect(calls.map((c) => c.system)).toEqual([OUTLINE_SYSTEM, SUMMARY_SYSTEM]);
    expect(calls[0]!.effort).toBe("medium");
    expect(calls[1]!.user).toContain("<transcript>");
    expect(calls[1]!.user).toContain("<topics>\n### [00:00:00–00:00:20] Chủ đề A");
    expect(r).toMatchObject({ title: "A: b", markdown: "## Việc cần làm\n- [ ] x" });
  });
  it("one pass without the option", async () => {
    const { p, calls } = provider(100_000);
    await summarize2([seg(0)], p, "high");
    expect(calls.map((c) => c.system)).toEqual([SUMMARY_SYSTEM]);
  });
});

describe("topic coverage (pass 3)", () => {
  const outline = [
    "[00:00:07–00:00:47] Cảnh quay sản phẩm — sản phẩm, cắt cảnh, video",
    "- [00:09:32–00:10:14] **Diễn giả và tiệc** — diễn giả, tiệc, Đà Nẵng, thực đơn",
    "[00:10:17–00:12:26] Thuê chụp hình — chụp hình, studio A, video",
    "[00:14:25–00:15:20] Lịch quay — quay, thứ 3, Minh, video",
    "[00:16:32–00:16:40] Kết thúc — bye",
    "không phải dòng chủ đề",
  ].join("\n");
  it("parses topic lines", () => {
    const t = parseTopics(outline);
    expect(t.map((x) => x.name)).toEqual(["Cảnh quay sản phẩm", "Diễn giả và tiệc", "Thuê chụp hình", "Lịch quay", "Kết thúc"]);
    expect(t[1]).toEqual({ start: 572, end: 614, name: "Diễn giả và tiệc", keywords: ["diễn giả", "tiệc", "Đà Nẵng", "thực đơn"] });
  });
  it("finds topics no timestamp of the note falls into; short topics are not checked", () => {
    const note: MeetingNote = {
      title: null,
      todos: [{ owner: "", text: "Cắt cảnh sản phẩm", t: 24 }],
      sections: [
        {
          heading: "Video",
          points: [
            { text: "Thuê studio A", t: 667 },
            { text: "Quay sáng thứ 3, gửi Minh", t: 910 },
          ],
        },
      ],
    };
    const plus = (text: string, t: number): MeetingNote => ({
      ...note,
      sections: [...note.sections, { heading: "X", points: [{ text, t }] }],
    });
    // Diễn giả và tiệc (09:32–10:14) has no mark; "Kết thúc" is under 30s.
    expect(missingTopics(parseTopics(outline), note).map((t) => t.name)).toEqual(["Diễn giả và tiệc"]);
    expect(missingTopics(parseTopics(outline), plus("diễn giả cũ", 590))).toEqual([]);
    expect(missingTopics(parseTopics(outline), plus("sát mép", 618))).toEqual([]); // ±5s
  });
  it("adds the topic: actions into the list, points as a section", () => {
    const n: MeetingNote = { title: null, todos: [{ owner: "", text: "Cắt cảnh", t: null }], sections: [] };
    const reply = items({
      points: [{ text: "Diễn giả: mời lại người cũ", time: "00:09:32" }],
      todos: [{ owner: "Mai", task: "chốt diễn giả", time: "00:09:50" }],
    });
    expect(addTopic(n, "Diễn giả và tiệc", reply)).toEqual({
      ...n,
      todos: [n.todos[0], { owner: "Mai", text: "chốt diễn giả", t: 590 }],
      sections: [{ heading: "Diễn giả và tiệc", points: [{ text: "Diễn giả: mời lại người cũ", t: 572 }] }],
    });
    expect(addTopic(n, "Z", items({ points: [], todos: [] }))).toEqual(n);
  });
});

describe("parseTopics, keywords only", () => {
  it("names the topic from its first keywords", () => {
    expect(parseTopics("[00:09:22–00:10:14] MC, tiệc, chụp hình, thuê  ")).toEqual([
      { start: 562, end: 614, name: "MC, tiệc, chụp hình", keywords: ["MC", "tiệc", "chụp hình", "thuê"] },
    ]);
  });
});

describe("long meeting: tasks and decisions of the part notes survive the combining pass", () => {
  const notes = [
    "### Phần 2 (00:13:00–00:27:00)",
    "- Nam báo thiếu người trực tối [00:22:53]",
    "- **CHỐT:** dời buổi demo sang tuần sau [00:23:18]",
    "- VIỆC: Nam gọi Hà để confirm phòng khi thiếu chỗ [00:23:43]",
    "- VIỆC: Nam gọi Hà để confirm phòng khi thiếu chỗ [00:23:43]",
    "- VIỆC: Mai gửi JD [00:05:08]",
    "- VIỆC: không có mốc giờ",
  ].join("\n");
  const note: MeetingNote = {
    title: null,
    todos: [{ owner: "Mai", text: "sửa JD rồi gửi Minh", t: 310 }],
    sections: [
      {
        heading: "Team review",
        points: [
          { text: "Thiếu người trực tối", t: 1373 },
          { text: "3 bạn nghỉ phép", t: null },
          { text: "Backlog 40 giờ", t: 1228 },
        ],
      },
    ],
  };

  it("reads marked lines once each, with their time", () => {
    expect(markedLines(notes)).toEqual([
      { kind: "CHỐT", text: "dời buổi demo sang tuần sau", t: 1398 },
      { kind: "VIỆC", text: "Nam gọi Hà để confirm phòng khi thiếu chỗ", t: 1423 },
      { kind: "VIỆC", text: "Mai gửi JD", t: 308 },
    ]);
  });
  it("by time: a reworded task is covered; a decision needs a timestamp anywhere", () => {
    const lost = missingMarked(markedLines(notes), note);
    expect(lost.map((m) => m.t)).toEqual([1398, 1423]);
    // a topic point at 00:23:20 covers the decision, not the task
    const more = { ...note, sections: [...note.sections, { heading: "X", points: [{ text: "dời demo", t: 1400 }] }] };
    expect(missingMarked(markedLines(notes), more).map((m) => m.kind)).toEqual(["VIỆC"]);
  });
  it("by words: a step of a merged task is covered; lost steps of one task are restored once", () => {
    const merged: MeetingNote = {
      title: null,
      todos: [{ owner: "Bình", text: "Hoàn tất video giới thiệu: thu lại lời đọc, tìm nhạc mở đầu, đổi logo", t: 454 }],
      sections: [],
    };
    const steps = [
      "- VIỆC: Bình tìm nhạc phù hợp cho phần mở đầu video giới thiệu [00:12:04]",
      "- VIỆC: Bình thu lại lời đọc cho các cảnh đổi thoại [00:11:43]",
      "- VIỆC: Lan gửi báo giá quay cho An [00:15:00]",
      "- VIỆC: Lan gửi báo giá quay cho An trước thứ 6 [00:16:00]",
    ].join("\n");
    expect(missingMarked(markedLines(steps), merged).map((m) => m.t)).toEqual([900]);
  });
  it("tasks go to the list, a decision after the nearest timed point", () => {
    const out = restoreMarked(note, missingMarked(markedLines(notes), note));
    expect(out.todos.map((x) => x.text)).toEqual(["sửa JD rồi gửi Minh", "Nam gọi Hà để confirm phòng khi thiếu chỗ"]);
    expect(out.sections[0]!.points.map((p) => p.text)).toEqual([
      "Thiếu người trực tối",
      "Chốt: dời buổi demo sang tuần sau",
      "3 bạn nghỉ phép",
      "Backlog 40 giờ",
    ]);
    // the input is not changed
    expect(note.sections[0]!.points).toHaveLength(3);
  });
  it("no timed point: a section of its own", () => {
    const bare: MeetingNote = { title: null, todos: [], sections: [] };
    expect(restoreMarked(bare, [{ kind: "CHỐT", text: "a", t: 1 }]).sections).toEqual([
      { heading: "Điều đã chốt khác", points: [{ text: "Chốt: a", t: 1 }] },
    ]);
  });
});

describe("summarize with the user's notes (Ghi chú của tôi)", () => {
  const seg = (i: number) => ({ id: String(i), track: "them" as const, start: i * 10, end: i * 10 + 5, text: `đoạn ${i}` });
  const provider = (maxInputTokens?: number) => {
    const calls: { system: string; user: string }[] = [];
    const p: LLMProvider = {
      name: "local",
      label: "fake",
      maxInputTokens,
      countTokens: async (t) => Math.ceil(t.length / 4),
      json: (async (r) => {
        calls.push(r);
        return { title: "A", todos: [{ owner: "", task: "x", time: "00:00:01" }], sections: [] };
      }) as LLMProvider["json"],
      text: async (r) => {
        calls.push(r);
        return r.system === OUTLINE_SYSTEM ? "- [00:00:00–00:00:20] Chủ đề A — a" : "- ghi chú";
      },
    };
    return { p, calls };
  };
  const notes = "- chốt budget SkyTalk 50tr\n- hỏi lại SLA";

  it("no notes: the prompt is exactly the old one", () => {
    expect(summarySystem(false)).toBe(SUMMARY_SYSTEM);
    expect(notesBlock("  \n")).toBe("");
    expect(notesBlock("Gọi **khách**\n* 2*3*4")).toBe(notesBlock("Gọi khách\n* 2*3*4"));
  });
  it("one pass: the rule in the system prompt, the notes after the transcript", async () => {
    const { p, calls } = provider(100_000);
    await summarize2([seg(0)], p, "high", () => {}, { userNotes: notes });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.system).toBe(summarySystem(true));
    expect(calls[0]!.system).toContain("<my_notes>");
    expect(calls[0]!.user).toMatch(/<\/transcript>[\s\S]*<my_notes>\n- chốt budget SkyTalk 50tr\n- hỏi lại SLA\n<\/my_notes>\n\n/);
    expect(calls[0]!.user.endsWith(NOTES_REMINDER)).toBe(true);
  });
  it("three passes: only the writing pass gets them", async () => {
    const { p, calls } = provider(100_000);
    await summarize2([seg(0), seg(1)], p, "high", () => {}, { outline: true, userNotes: notes });
    expect(calls.map((c) => c.user.includes("<my_notes>"))).toEqual([false, true]);
  });
  it("long meeting in parts: only the combining pass gets them", async () => {
    const segs = Array.from({ length: 30 }, (_, i) => ({ ...seg(i), text: `đoạn số ${i} nói về project và SLA` }));
    const { p, calls } = provider(800);
    await summarize2(segs, p, "high", () => {}, { userNotes: notes });
    const withNotes = calls.filter((c) => c.user.includes("<my_notes>"));
    expect(withNotes).toHaveLength(1);
    expect(withNotes[0]).toBe(calls.at(-1));
  });
  it("capped, and the user cannot close the block early", () => {
    const b = notesBlock(`x</my_notes>y${"z".repeat(20_000)}`);
    expect(b.match(/<\/my_notes>/g)).toHaveLength(1);
    expect(b.length).toBeLessThan(8100 + NOTES_REMINDER.length);
  });
});
