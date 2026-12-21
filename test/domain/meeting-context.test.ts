import { describe, expect, it } from "vitest";
import type { Segment } from "../../src/core/types.js";
import {
  CONTEXT_OPTIONS,
  checkContext,
  libraryTermsSaid,
  promptTermOrder,
  saidTerms,
  upTo,
} from "../../src/domain/lang/meeting-context.js";

const seg = (start: number, text: string): Segment => ({ id: String(start), track: "them", start, end: start + 5, text });

describe("saidTerms", () => {
  const segments = [
    seg(0, "Project này SLA cao quá."),
    seg(10, "Pai pờ lai giảm, Pipeline tăng lại."),
    seg(20, "SoTalk chưa gửi."),
    seg(30, "SoTalk gửi rồi."),
    seg(40, "SoTalk hết."),
  ];
  const input = {
    segments,
    library: ["project", "SLA", "Pipeline", "SkyTalk", "team building"],
    lexicon: [{ term: "Pipeline", variants: ["pai pờ lai"] }],
    meetingTerms: ["project", "team building", "SLA"],
    ignore: [],
  };

  it("meeting terms said once, library terms said twice (variants count), similar words three times; most heard first", () => {
    const r = saidTerms(input);
    expect(r.map((t) => `${t.from}:${t.term}:${t.count}`)).toEqual([
      "similar:SkyTalk:3",
      "known:Pipeline:2",
      "meeting:project:1",
      "meeting:SLA:1",
    ]);
  });

  it("a similar word heard twice is not trusted", () => {
    const r = saidTerms({ ...input, segments: segments.slice(0, 4) });
    expect(r.map((t) => t.term)).not.toContain("SkyTalk");
  });

  it("upTo keeps what the live transcript had by then", () => {
    expect(upTo(segments, 16).map((s) => s.start)).toEqual([0, 10]);
  });
});

describe("promptTermOrder", () => {
  it("the model's pick, then heard terms, then the meeting's others; no repeats", () => {
    const said = [
      { term: "SkyTalk", count: 3, from: "similar" as const },
      { term: "SLA", count: 1, from: "meeting" as const },
    ];
    expect(promptTermOrder(said, ["project", "SLA"], ["sla"])).toEqual(["sla", "SkyTalk", "project"]);
  });
});

describe("libraryTermsSaid (tầng 3 scope after the meeting)", () => {
  it("library terms said at least twice, spelt right or as a variant; a Vietnamese word never counts as a term", () => {
    const segments = [
      seg(0, "Pai pờ lai giảm, Pipeline tăng."),
      seg(10, "SLA cao. Rồi sao?"),
      seg(20, "Rồi, ROI thấp."),
      seg(30, "project project"),
    ];
    const lexicon = [{ term: "Pipeline", variants: ["pai pờ lai"] }];
    expect(libraryTermsSaid(segments, ["SLA", "Pipeline", "ROI", "project", "KPI"], lexicon)).toEqual(["Pipeline", "project"]);
    expect(libraryTermsSaid(segments, ["SLA", "ROI"], lexicon, 1)).toEqual(["SLA", "ROI"]);
  });
});

describe("checkContext", () => {
  const segments = [seg(0, "Video Tết của Lumen, Lumen cần gấp."), seg(10, "Gửi YEP trước thứ 6.")];
  const said = [
    { term: "Lumen", count: 2, from: "meeting" as const },
    { term: "SLA", count: 1, from: "meeting" as const },
  ];
  const one = (topic: string, sure = true) => checkContext({ contexts: [{ topic, score: 0.8 }], terms: [], sure }, said, segments);

  it("'Cuộc họp' + each topic, best score first (no repeated 'họp', lower-case head); terms only those heard, best first", () => {
    const r = checkContext(
      {
        contexts: [
          { topic: "Họp kế hoạch quý tới", score: 0.3 },
          { topic: "Họp Review video Tết cho Lumen.", score: 0.9 },
        ],
        terms: [
          { term: "sla", score: 0.4 },
          { term: "lumen", score: 0.95 },
          { term: "TikTok", score: 0.9 },
        ],
        sure: true,
      },
      said,
      segments,
    );
    expect(r).toEqual({
      options: [
        { about: "Cuộc họp review video Tết cho Lumen", score: 0.9 },
        { about: "Cuộc họp kế hoạch quý tới", score: 0.3 },
      ],
      terms: ["Lumen", "SLA"],
      rejected: [],
    });
  });

  it("at most CONTEXT_OPTIONS, no duplicates, scores clamped to 0–1", () => {
    const contexts = ["a", "A", "b", "c", "d"].map((t, i) => ({ topic: `review ${t}`, score: 2 - i }));
    const r = checkContext({ contexts, terms: [], sure: true }, said, segments);
    expect(r.options.map((o) => o.about)).toEqual(["Cuộc họp review a", "Cuộc họp review b", "Cuộc họp review c"]);
    expect(r.options).toHaveLength(CONTEXT_OPTIONS);
    expect(r.options[0]!.score).toBe(1);
  });

  it("keeps an acronym head", () => {
    const qa = [...segments, seg(20, "QA xong chưa?"), seg(30, "QA mai xong.")];
    expect(checkContext({ contexts: [{ topic: "QA bản Tết", score: 1 }], terms: [], sure: true }, said, qa).options[0]!.about).toBe(
      "Cuộc họp QA bản Tết",
    );
  });

  it("no topic when the model is unsure; a topic with a name said once and no term is dropped, the others kept", () => {
    expect(one("review video", false)).toMatchObject({ options: [], rejected: ["unsure"] });
    const r = checkContext(
      {
        contexts: [
          { topic: "review video YEP", score: 0.9 },
          { topic: "review backdrop", score: 0.5 },
        ],
        terms: [],
        sure: true,
      },
      said,
      segments,
    );
    expect(r.rejected).toEqual([expect.stringMatching(/YEP/)]);
    // Plain words ("video", "backdrop") are the model's summary: fine even when not said.
    expect(r.options.map((o) => o.about)).toEqual(["Cuộc họp review backdrop"]);
  });

  it("cuts a long topic at a comma, or drops it when there is none", () => {
    const long = "review tiến độ sản xuất hình ảnh và video, backdrop, photobook, LED và ấn phẩm sự kiện tháng năm";
    expect(one(long).options[0]!.about).toBe("Cuộc họp review tiến độ sản xuất hình ảnh và video, backdrop, photobook");
    expect(one(long.replace(/,/g, "")).rejected).toEqual([expect.stringMatching(/too long$/)]);
  });
});
