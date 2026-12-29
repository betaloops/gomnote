/** The templates offered first for a finished meeting (src/domain/summarize/template-match.ts). */
import { describe, expect, it } from "vitest";
import type { SummaryTemplate } from "../../src/core/data.js";
import { clearTemplate, fittingTemplates, type MeetingLook } from "../../src/domain/summarize/template-match.js";

/** `lines`: [speaker, text]; each takes the same share of the meeting. "me" = the microphone. */
function look(title: string, min: number, lines: [string, string][], more: Partial<MeetingLook> = {}): MeetingLook {
  const each = (min * 60) / lines.length;
  return {
    title,
    summary: null,
    durationSec: min * 60,
    segments: lines.map(([who, text], i) => ({
      track: who === "me" ? "me" : "them",
      ...(who === "me" ? {} : { speaker: who }),
      start: i * each,
      end: (i + 1) * each,
      text,
    })),
    ...more,
  };
}

describe("fittingTemplates", () => {
  it("a team going round with what each did: the stand-up first, no 1:1", () => {
    const r = fittingTemplates(
      look("Họp sáng", 12, [
        ["me", "Hôm qua mình đã làm xong phần đăng nhập, hôm nay sẽ làm phần thanh toán."],
        ["S1", "Em đang vướng chỗ cài đặt, hôm nay em sẽ làm tiếp."],
        ["S2", "Hôm qua em đã làm báo cáo, không có blocker."],
      ]),
    );
    expect(r[0]).toBe("daily");
    expect(r).not.toContain("one-on-one");
  });

  it("speakers not told apart yet (live transcript): two tracks are not two people", () => {
    const m = look("Họp", 20, [
      ["me", "Chào mọi người, mình bắt đầu nhé."],
      ["S1", "Vâng, em nghe rõ."],
    ]);
    expect(fittingTemplates(m)).toContain("one-on-one");
    expect(fittingTemplates({ ...m, segments: m.segments.map(({ speaker: _, ...x }) => x) })).toEqual([]);
  });

  it("four people reporting for an hour: the weekly meeting, not the stand-up", () => {
    const r = fittingTemplates(
      look("Cập nhật công việc", 60, [
        ["me", "Tuần này mình nghe báo cáo của từng team rồi chốt ưu tiên."],
        ["S1", "Tuần trước số liệu tăng, KPI đạt, tiến độ ổn."],
        ["S2", "Tuần sau bên em xong, target tháng này giữ nguyên."],
        ["S3", "Hôm nay em báo cáo nhanh."],
      ]),
    );
    expect(r[0]).toBe("weekly");
    expect(r).not.toContain("daily");
  });

  it("an interview with a candidate, by what was said", () => {
    const r = fittingTemplates(
      look("Trao đổi", 40, [
        ["me", "Bạn giới thiệu kinh nghiệm trong CV giúp mình, vì sao ứng tuyển vị trí này?"],
        ["S1", "Ở công ty cũ em làm ba năm. Mức lương em mong muốn thì mình trao đổi thêm, thử việc hai tháng."],
      ]),
    );
    expect(r[0]).toBe("interview-hiring");
  });

  it("the title and the summary count too, whole words only", () => {
    expect(fittingTemplates(look("Brainstorm tên sản phẩm", 30, [["S1", "Ừ."]]))[0]).toBe("brainstorm");
    const s = "- Bên khách đồng ý báo giá, hợp đồng ký tuần tới";
    expect(fittingTemplates(look("Trao đổi", 30, [["S1", "Ừ."]], { summary: s }))[0]).toBe("client");
    expect(fittingTemplates(look("Reviewer", 30, [["S1", "Ừ."]]))).toEqual([]);
  });

  it("a word said once in a long meeting weighs little", () => {
    const long: [string, string][] = Array.from({ length: 60 }, (_, i) => [`S${i % 3}`, "nội dung khác nhau từng chút một ".repeat(20)]);
    expect(fittingTemplates(look("Họp", 90, [...long, ["S1", "một ý tưởng"], ["S2", "một ứng viên"]]))).toEqual([]);
  });

  it("the folder's and the suggested template are in the list; nothing told = an empty one, never general", () => {
    const plain = look("Họp", 30, [["S1", "Ừ."]]);
    expect(fittingTemplates(plain)).toEqual([]);
    expect(fittingTemplates({ ...plain, folder: "review" })).toEqual(["review"]);
    expect(fittingTemplates({ ...plain, folder: "general", suggested: "daily" })).toEqual(["daily"]);
  });

  it("the user's own template, by its name and headings; an edited built-in stays one entry", () => {
    const retro: SummaryTemplate = {
      id: "t0123456789",
      name: "Họp rút kinh nghiệm",
      hint: "",
      sections: [
        { heading: "Làm tốt", guide: "" },
        { heading: "Cần cải thiện", guide: "" },
      ],
      rules: "",
    };
    const m = look("Rút kinh nghiệm sự kiện", 30, [["S1", "Ừ."]], { summary: "- Làm tốt khâu đón khách\n- Cần cải thiện khâu âm thanh" });
    expect(fittingTemplates(m, [retro])[0]).toBe(retro.id);
    const daily = fittingTemplates(look("Daily", 10, [["S1", "Ừ."]]), [{ ...retro, id: "daily" }]);
    expect(daily.filter((x) => x === "daily")).toHaveLength(1);
  });

  it("clearTemplate: only a kind far enough ahead; the suggestion, the folder and a user's own template do not count", () => {
    const weekly = "Tuần này báo cáo số liệu, tuần trước KPI đạt, tuần sau giữ tiến độ, họp tuần tới chốt ưu tiên.";
    expect(clearTemplate(look("", 60, [["S1", weekly]]))).toBe("weekly");
    expect(clearTemplate(look("", 60, [["S1", `${weekly} Khách hàng, đối tác, hợp đồng, báo giá, bên khách.`]]))).toBeNull();
    expect(clearTemplate(look("", 60, [["S1", "Tuần này mình báo cáo nhanh."]]))).toBeNull();
    const plain: MeetingLook = look("", 30, [["S1", "Ừ."]], { folder: "review", suggested: "review" });
    expect(clearTemplate(plain)).toBeNull();
  });

  it("at most three", () => {
    expect(fittingTemplates(look("Review ý tưởng với khách hàng, ứng viên, weekly", 30, [["S1", "Ừ."]]))).toHaveLength(3);
  });
});
