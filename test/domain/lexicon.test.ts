import { describe, expect, it } from "vitest";
import path from "node:path";
import { Lexicon, maxDistance } from "../../src/domain/lang/lexicon.js";
import { LexiconRepo } from "../../src/adapters/storage/glossary.js";
import { levenshtein, norm, stripDiacritics, words } from "../../src/domain/lang/normalize.js";

// Neutral test data, independent of the packs shipped in data/lexicon/.
const files = [path.resolve("test/fixtures/lexicon.json")];
const seed = new LexiconRepo(files).load();

describe("normalize", () => {
  it("strips Vietnamese diacritics and đ", () => {
    expect(stripDiacritics("Đường prô dếch")).toBe("Duong pro dech");
    expect(norm("Cái PRÔ DẾCH này, SLA!")).toBe("cai pro dech nay sla");
  });
  it("splits words with offsets", () => {
    const ws = words("ừ, prô dếch.");
    expect(ws.map((w) => w.n)).toEqual(["u", "pro", "dech"]);
    expect("ừ, prô dếch.".slice(ws[1]!.start, ws[2]!.end)).toBe("prô dếch");
  });
  it("levenshtein with early exit", () => {
    expect(levenshtein("project", "projet")).toBe(1);
    expect(levenshtein("abc", "xyz", 1)).toBe(2);
  });
});

describe("tầng 3 lexicon", () => {
  const lex = new Lexicon(seed, ["project", "SLA", "go live", "team building", "KPI", "budget"]);

  it("fixes a mixed sentence", () => {
    const r = lex.correctText("cái prô dếch này ét eo ây đang trễ, mình pause gô lai đi");
    expect(r.text).toBe("cái project này SLA đang trễ, mình pause go live đi");
    expect(r.changes).toHaveLength(3);
  });

  it("matches diacritic variants and joined spellings", () => {
    expect(lex.correctText("Pro Dech mới").text).toBe("project mới");
    expect(lex.correctText("sửa tim biu đinh").text).toBe("sửa team building");
    expect(lex.correctText("projet này").text).toBe("project này");
  });

  it("keeps punctuation and surrounding text", () => {
    expect(lex.correctText("Ok, prô dếch. Xong!").text).toBe("Ok, project. Xong!");
  });

  it("does not touch already-correct terms (no case change)", () => {
    const r = lex.correctText("Project này ổn");
    expect(r.text).toBe("Project này ổn");
    expect(r.changes).toHaveLength(0);
  });

  it("only applies terms in this session's glossary", () => {
    const tiny = new Lexicon(seed, ["project"]);
    expect(tiny.correctText("ét eo ây trễ").text).toBe("ét eo ây trễ");
  });

  it("does not fuzzy-match short variants into ordinary Vietnamese words", () => {
    // "ét eo" ≠ "ét eo ây"; exact entries need full match
    expect(lex.correctText("ét eo ơi").text).toBe("ét eo ơi");
    // "ca" / "cây" alone must not become KPI
    expect(lex.correctText("cây bút").text).toBe("cây bút");
  });

  it("does not turn 'đẹp lại' into 'deadline' (found in the first e2e run)", () => {
    const l = new Lexicon(seed, ["deadline"]);
    expect(l.correctText("làm đẹp lại cái banner").text).toBe("làm đẹp lại cái banner");
    expect(l.correctText("đec lại là thứ 6").text).toBe("deadline là thứ 6"); // explicit variant
  });

  it("distance bound grows with length", () => {
    expect(maxDistance(3)).toBe(0);
    expect(maxDistance(6)).toBe(0);
    expect(maxDistance(8)).toBe(1);
    expect(maxDistance(12)).toBe(2);
  });
});

describe("tầng 3 never swallows a neighbouring word", () => {
  const lex = new Lexicon(seed, ["team building", "project"]);
  it("keeps 'QA' before 'team building'", () => {
    const r = lex.correctText("nhân sự có 2 backend, 2 QA, team building tháng sau");
    expect(r.text).toBe("nhân sự có 2 backend, 2 QA, team building tháng sau");
    expect(r.changes).toEqual([]);
  });
  it("keeps the word after a fixed term", () => {
    expect(lex.correctText("chạy prô dếch ok nhé").text).toBe("chạy project ok nhé");
  });
});

describe("tầng 3 leaves ordinary Vietnamese alone", () => {
  const lex = new Lexicon(seed, ["funnel"]);
  it.each(["còn cái phần nào chờ thì cứ để", "nhắc nhẹ về cái phần này cho cái phần chụp hình"])("%s", (t) => {
    expect(lex.correctText(t).text).toBe(t);
  });
  it("still fixes the listed variant", () => {
    expect(lex.correctText("cái phăn nồ tuần này").text).toBe("cái funnel tuần này");
  });
});

describe("tầng 3: a term's own spelling never eats a Vietnamese word", () => {
  it("“rồi” stays “rồi” with ROI in the session; ROI and its variants still match", () => {
    const lex = new Lexicon(seed, ["ROI", "project"]);
    expect(lex.correctText("Ok, rồi, vậy đi ha. Xong rồi em gửi.").text).toBe("Ok, rồi, vậy đi ha. Xong rồi em gửi.");
    expect(lex.correctText("cái rô ai đang thấp").text).toBe("cái ROI đang thấp");
  });
});
