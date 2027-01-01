import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { acceptEdit } from "../../src/domain/lang/refine.js";
import { changedMeaning } from "../../src/domain/lang/meaning-guard.js";

describe("changedMeaning: what layer 4 must not touch", () => {
  it.each([
    ["mình không đồng ý với cái này", "mình đồng ý với cái này", "negation"],
    ["mình đồng ý với phương án này", "mình không đồng ý với phương án này", "negation"],
    ["bên em chưa gửi cho khách", "bên em đã gửi cho khách", "negation"],
    ["we can't ship this week", "we can ship this week", "negation"],
    ["ngân sách là 15 triệu nhé", "ngân sách là 50 triệu nhé", "number"],
    ["ngân sách năm triệu hai", "ngân sách hai triệu năm", "number"],
    ["khoảng mười lăm người", "khoảng năm mươi người", "number"],
    ["tăng 1.5 lần", "tăng 15 lần", "number"],
    ["giảm 10% so với kế hoạch", "giảm 10 so với kế hoạch", "number"],
    ["about fifteen people", "about fifty people", "number"],
    ["họp lại vào thứ hai nhé", "họp lại vào thứ ba nhé", "number"],
    ["tuần sau mình chốt", "tuần trước mình chốt", "date"],
    ["xong trong ba ngày", "xong trong ba tháng", "date"],
    ["let's meet on Monday", "let's meet on Sunday", "date"],
  ])("%s → %s", (from, to, kind) => {
    expect(changedMeaning(from, to)).toBe(kind);
    expect(acceptEdit(from, to).ok).toBe(false);
  });

  it("is what stops an edit as long and as similar as the original", () => {
    expect(acceptEdit("ngân sách là 15 triệu nhé", "ngân sách là 50 triệu nhé")).toEqual({ ok: false, reason: "changes a number" });
  });

  it("a number or a negation next to a fixed term must still be there", () => {
    expect(changedMeaning("mình có hai ri pót cần xem", "mình có hai report cần xem")).toBeNull();
    expect(changedMeaning("mình có hai ri pót cần xem", "mình có report cần xem")).toBe("number");
    expect(changedMeaning("bên em không ri pót hằng tuần", "bên em report hằng tuần")).toBe("negation");
    expect(changedMeaning("còn ba ba cờ lóc chưa làm", "còn backlog chưa làm")).toBe("number");
  });

  it("every known mishearing may become its term", () => {
    const dir = path.resolve("data/lexicon");
    const refused: string[] = [];
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json"))) {
      const { entries } = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as { entries: { term: string; variants: string[] }[] };
      expect(entries.length).toBeGreaterThan(0);
      for (const { term, variants } of entries)
        for (const v of variants) if (changedMeaning(`mình xem ${v} nhé`, `mình xem ${term} nhé`)) refused.push(`${v} → ${term}`);
    }
    expect(refused).toEqual([]);
  });

  it("term fixes pass, also when a misheard syllable happens to be a number or a date", () => {
    for (const [from, to] of [
      ["cái prô dếch này gấp quá anh ơi", "cái project này gấp quá anh ơi"],
      ["xem lại ba cờ lóc đi", "xem lại backlog đi"],
      ["cái một đun này lỗi", "cái module này lỗi"],
      ["khách bê tu bê của mình", "khách B2B của mình"],
      ["khách bê hai bê của mình", "khách B2B của mình"],
      ["anh gửi mai cho khách nhé", "anh gửi mail cho khách nhé"],
      ["lịch oan on oan với sếp", "lịch one on one với sếp"],
      ["không, cái đét lai là 15 tỷ", "Không, cái deadline là 15 tỉ"],
    ] as const)
      expect([from, changedMeaning(from, to)]).toEqual([from, null]);
  });
});
