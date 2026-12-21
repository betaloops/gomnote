import { describe, expect, it } from "vitest";
import type { Segment } from "../../src/core/types.js";
import { liveTermHints, type LiveTermsInput } from "../../src/domain/lang/live-terms.js";
import { mergeTermHints } from "../../src/domain/lang/term-hints.js";

const seg = (start: number, text: string): Segment => ({ id: String(start), track: "them", start, end: start + 5, text });

const base = (o: Partial<LiveTermsInput>): LiveTermsInput => ({
  segments: [],
  notes: "",
  library: ["SkyTalk", "Pipeline", "team building", "project", "CSAT", "SLA"],
  lexicon: [{ term: "team building", variants: ["tim biu đinh"] }],
  meetingTerms: ["project"],
  ignore: [],
  dismissed: [],
  ...o,
});

const brief = (i: LiveTermsInput) => liveTermHints(i).map((h) => [h.kind, h.term, h.heard ?? null, h.count, h.inNotes]);

describe("live term suggestions", () => {
  it("offers library terms the meeting lacks: said twice (a tầng 3 variant counts), or typed in the notes once", () => {
    const segments = [
      seg(10, "Pipeline tuần này giảm, project vẫn chạy."),
      seg(20, "Còn Pipeline thì để sau, CSAT với CSAT nữa."),
      seg(30, "Cái tim biu đinh cần chốt."),
      seg(40, "Team building mới chưa lên."),
      seg(50, "SLA hơi gắt."),
    ];
    expect(brief(base({ segments, notes: "- SkyTalk: gửi báo giá" }))).toEqual([
      ["known", "SkyTalk", null, 0, true],
      ["known", "Pipeline", null, 2, false],
      ["known", "team building", null, 2, false],
    ]); // CSAT (4 letters) is never offered: short terms pull near-sounding words (lab #3)
    const h = liveTermHints(base({ segments }))[0]!;
    expect(h).toMatchObject({ key: "pipeline", quote: "Pipeline tuần này giảm, project vẫn chạy.", at: 10 });
  });

  it("a misheard library term offers the LIBRARY spelling, not whisper's", () => {
    const segments = [seg(10, "Bên SoTalk gửi file."), seg(20, "SoTalk chưa trả lời.")];
    expect(brief(base({ segments }))).toEqual([["similar", "SkyTalk", "SoTalk", 2, false]]);
    expect(liveTermHints(base({ segments }))[0]!.key).toBe("sotalk");
    // Already in the meeting (the prompt has it, whisper still writes it so): nothing to add.
    expect(brief(base({ segments, meetingTerms: ["SkyTalk"] }))).toEqual([]);
  });

  it("new words: name-like (a capital past the first letter), said in ≥ 2 sentences; everyday English is not offered", () => {
    const segments = [
      seg(10, "Chuyển email flow sang Mailchimp, order này ok."),
      seg(20, "Mailchimp tính phí theo contact, order nhiều."),
      seg(30, "Offer iPhone chạy rồi, offer tốt."),
      seg(40, "iPhone hết hàng, Offer mới."),
      seg(50, "HR HR gửi CV."),
    ];
    expect(brief(base({ segments }))).toEqual([["new", "iPhone", null, 2, false]]);
    // Mailchimp (capital only first) and HR (one sentence) stay out; HR in two sentences is offered.
    expect(brief(base({ segments: [...segments, seg(60, "Bên HR đã duyệt.")] })).map((x) => x[1])).toEqual(["HR", "iPhone"]);
  });

  it("ignored terms and terms dismissed in this meeting are not offered", () => {
    const segments = [seg(10, "Pipeline thấp, iPhone hết."), seg(20, "Pipeline với iPhone.")];
    expect(brief(base({ segments })).map((x) => x[1])).toEqual(["Pipeline", "iPhone"]);
    expect(brief(base({ segments, ignore: ["iphone"] })).map((x) => x[1])).toEqual(["Pipeline"]);
    expect(brief(base({ segments, dismissed: ["pipeline"] })).map((x) => x[1])).toEqual(["iPhone"]);
  });

  it("an ordinary word two edits from a library term is not a mishearing; a lexicon variant is never a new term", () => {
    const connect = [seg(10, "Mình connect với bên đó."), seg(20, "Connect lại sau.")];
    expect(brief(base({ segments: connect, library: ["content"] }))).toEqual([]);
    const roman = [seg(10, "OnBoring tuần này 1.200."), seg(20, "OnBoring vượt KPI.")];
    const lexicon = [{ term: "onboarding", variants: ["OnBoring"] }];
    expect(brief(base({ segments: roman, library: ["onboarding"], lexicon }))).toEqual([["known", "onboarding", null, 2, false]]);
    expect(brief(base({ segments: roman, library: ["onboarding"], lexicon, meetingTerms: ["onboarding"] }))).toEqual([]);
  });

  it("“đi” is not the term “DI”", () => {
    const segments = [seg(10, "Em đi về trước."), seg(20, "Đi họp đi.")];
    expect(brief(base({ segments, library: ["DI"] }))).toEqual([]);
  });
});

describe("hints of a new run and the live ones", () => {
  const h = (term: string, live?: boolean) => ({ term, tag: null, at: 0, quote: "", count: 2, ...(live ? { live } : {}) });
  it("keeps live hints the run did not find again, drops the run's old ones", () => {
    expect(mergeTermHints([h("SoTalk", true), h("Old"), h("iPhone", true)], [h("IPHONE"), h("GDPR")]).map((x) => x.term)).toEqual([
      "IPHONE",
      "GDPR",
      "SoTalk",
    ]);
  });
});

describe("replaying a meeting as a user who uses every suggestion (cli live-terms)", () => {
  it("uses known and similar ones from the time they appear, puts new ones off; used terms join the meeting", async () => {
    const { simulateLiveTerms } = await import("../../src/domain/lang/live-terms.js");
    const segments = [
      seg(10, "Pipeline giảm, iPhone hết."),
      seg(20, "Pipeline tăng, iPhone về."),
      seg(70, "Bên SoTalk gửi file."),
      seg(80, "SoTalk chưa trả lời, Pipeline ổn."),
    ];
    const { dismissed: _, ...input } = base({ segments });
    const r = simulateLiveTerms(input, { stepSec: 30 });
    expect(r.used.map((u) => [u.at, u.kind, u.term, u.heard ?? null])).toEqual([
      [30, "known", "Pipeline", null],
      [90, "similar", "SkyTalk", "SoTalk"],
    ]); // iPhone (new): "Để sau", never in the prompt (lab #2)
    expect(r.terms).toEqual(["project", "Pipeline", "SkyTalk"]);
  });
});
