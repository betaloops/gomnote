/**
 * Which summary templates fit a meeting, for the short lists of the "AI summary" menu and the "Create notes" button
 * (docs/design/summary-templates.md "Templates that fit"). From what was said, the title, the summary, how many people
 * spoke and for how long: no LLM. `clearTemplate`: the one "Create notes" takes when nobody chose one. Pure.
 */
import type { SummaryTemplate } from "../../core/data.js";
import { BUILT_IN_TEMPLATES, GENERAL_TEMPLATE } from "../prompts/templates.js";

export interface MeetingLook {
  title: string;
  summary: string | null;
  segments: readonly { track: string; speaker?: string; start: number; end: number; text: string }[];
  durationSec: number;
  /** The folder's template: its meetings are usually of that kind. */
  folder?: string | null;
  /** The template already suggested for this meeting (session.json `templateSuggest`). */
  suggested?: string | null;
}

/** Words that tell a kind of meeting: `strong` ones count double. No industry terms. */
const CUES: Record<string, { strong: string[]; weak: string[] }> = {
  daily: {
    strong: ["daily", "standup", "stand up", "blocker", "blocked", "đang vướng", "đã làm", "sẽ làm"],
    weak: ["hôm qua", "hôm nay", "vướng mắc", "yesterday", "today"],
  },
  weekly: {
    strong: ["giao ban", "họp tuần", "hàng tuần", "weekly", "tuần này", "tuần trước", "tuần sau", "this week", "last week"],
    weak: [
      "báo cáo",
      "số liệu",
      "kpi",
      "target",
      "tiến độ",
      "mục tiêu tháng",
      "tháng này",
      "tháng trước",
      "ưu tiên",
      "next week",
      "report",
    ],
  },
  "one-on-one": {
    strong: ["1 1", "1on1", "one on one", "định hướng", "lộ trình", "phát triển bản thân", "nguyện vọng", "career", "growth"],
    weak: ["kỳ vọng", "kỹ năng", "khó khăn", "hỗ trợ em", "em cảm thấy", "em thấy", "góp ý cho em", "expectations", "skills"],
  },
  review: {
    strong: ["review", "feedback", "góp ý", "nhận xét", "bản nháp", "bản sửa", "draft", "sửa lại", "chỉnh lại", "revise"],
    weak: ["phiên bản", "version", "thiết kế", "design", "duyệt", "bỏ đoạn", "bỏ phần", "giữ nguyên", "chỉnh sửa"],
  },
  brainstorm: {
    strong: ["brainstorm", "ý tưởng", "idea", "ideas", "concept", "what if"],
    weak: ["hay là mình", "thử nghĩ", "sáng tạo", "đề xuất", "hướng khác", "gợi ý"],
  },
  client: {
    strong: ["khách hàng", "bên khách", "báo giá", "hợp đồng", "đối tác", "client", "proposal", "contract", "quotation"],
    weak: ["khách", "bên anh", "bên chị", "bên em", "brief", "ngân sách", "phạm vi", "scope", "customer"],
  },
  "interview-hiring": {
    strong: ["ứng viên", "ứng tuyển", "cv", "mức lương", "thử việc", "công ty cũ", "candidate", "salary", "notice period"],
    weak: ["phỏng vấn", "interview", "kinh nghiệm", "điểm mạnh", "điểm yếu", "tuyển dụng", "vị trí"],
  },
  "interview-user": {
    strong: ["phỏng vấn người dùng", "người dùng", "trải nghiệm", "bất tiện", "thói quen", "user interview", "pain point", "usability"],
    weak: ["phỏng vấn", "interview", "thường dùng", "đang dùng", "khó dùng", "nhu cầu", "users"],
  },
};

/** Below this a template has nothing going for it. */
const MIN_SCORE = 1.5;

/** Lower case, words only, one space between and around them: a cue is then found as whole words. */
const words = (s: string) =>
  ` ${s
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()} `;

const times = (text: string, cue: string) => text.split(` ${cue} `).length - 1;

/** How much a cue is part of the text: 1 = said once per 1000 words or more (once is enough in a short text). */
const weight = (text: string, thousands: number, cue: string) => Math.min(1, times(text, cue) / thousands);

/**
 * People who really spoke: 5% of the speech or more. 0 = not known: the live transcript has one "them" for everybody, and
 * one "me" for everybody in the room.
 */
function talkers(segments: MeetingLook["segments"]): number {
  if (segments.some((s) => s.track !== "me" && !s.speaker) || segments.every((s) => s.track === "me" && !s.speaker)) return 0;
  const sec = new Map<string, number>();
  let all = 0;
  for (const s of segments) {
    const d = Math.max(0, s.end - s.start);
    const who = s.speaker ?? s.track;
    sec.set(who, (sec.get(who) ?? 0) + d);
    all += d;
  }
  return [...sec.values()].filter((d) => d >= all * 0.05).length;
}

/** What the number of people and the length say. Nothing when the number is not known. */
function shape(id: string, people: number, min: number): number {
  if (!people) return 0;
  switch (id) {
    case "daily":
      return min > 40 ? -3 : people >= 3 && min <= 20 ? 1.5 : 0;
    case "weekly":
      return people >= 4 && min >= 25 ? 1.5 : people <= 2 ? -1 : 0;
    case "one-on-one":
      return people === 2 ? 1.5 : people > 2 ? -4 : 0;
    case "interview-hiring":
    case "interview-user":
      return people > 4 ? -2 : 0;
    default:
      return 0;
  }
}

/** Pairs of neighbouring words: single Vietnamese syllables say too little. */
function pairs(text: string): Set<string> {
  const w = text.trim().split(" ");
  return new Set(w.slice(1).map((x, i) => `${w[i]} ${x}`));
}

/** Every template with something going for it, best first; "general" is never one of them. */
export function rankTemplates(m: MeetingLook, own: readonly SummaryTemplate[] = []): { id: string; score: number }[] {
  const title = words(m.title);
  const summary = words(m.summary ?? "");
  const said = words(m.segments.map((s) => s.text).join(" "));
  const thousands = Math.max(1, said.split(" ").length / 1000);
  const people = talkers(m.segments);
  const min = m.durationSec / 60;
  const cue = (c: string) => 3 * Math.min(1, times(title, c)) + 1.5 * Math.min(1, times(summary, c)) + weight(said, thousands, c);

  // A user's own template: how much of its name, hint and headings the title and the summary share.
  const text = pairs(title + (m.summary ? summary : said));
  const ownScore = (t: SummaryTemplate) => {
    const mine = [...pairs(words([t.name, t.hint, ...t.sections.map((s) => s.heading)].join(" ")))];
    const share = mine.length ? mine.filter((p) => text.has(p)).length / mine.length : 0;
    return 6 * share + (words(t.name).trim() && title.includes(words(t.name)) ? 4 : 0);
  };

  const all = [...own.filter((t) => !CUES[t.id]), ...BUILT_IN_TEMPLATES.filter((t) => t.id !== GENERAL_TEMPLATE)];
  return all
    .map((t) => {
      const c = CUES[t.id];
      const sum = (list: string[]) => list.reduce((n, x) => n + cue(x), 0);
      const kind = c ? sum(c.strong) + sum(c.weak) / 2 + shape(t.id, people, min) : ownScore(t);
      return { id: t.id, score: kind + (t.id === m.folder ? 3 : 0) + (t.id === m.suggested ? 4 : 0) };
    })
    .filter((x) => x.score >= MIN_SCORE)
    .sort((a, b) => b.score - a.score);
}

/** For `clearTemplate`: this score, and this far ahead of the next one (measured: docs/design/summary-templates.md). */
const CLEAR = { score: 3.5, lead: 1 };

/**
 * The built-in kind the meeting clearly is, null = not sure. Never a user's own template: it is matched by the words of
 * its headings, and an hour of talk has them all.
 */
export function clearTemplate(m: Omit<MeetingLook, "folder" | "suggested">): string | null {
  const [first, second] = rankTemplates({ ...m, folder: null, suggested: null });
  return first && first.score >= CLEAR.score && first.score - (second?.score ?? 0) >= CLEAR.lead ? first.id : null;
}

/** The best `max` templates, best first. [] = nothing fits more than the rest. */
export const fittingTemplates = (m: MeetingLook, own: readonly SummaryTemplate[] = [], max = 3): string[] =>
  rankTemplates(m, own)
    .slice(0, max)
    .map((x) => x.id);
