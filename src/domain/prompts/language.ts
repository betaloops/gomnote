/**
 * The language the notes are written in ("vi" or "en"). The prompts are Vietnamese and were measured writing Vietnamese:
 * for "vi" nothing here changes them. For "en" the phrases that end up in the notes, or that ask for Vietnamese, are
 * swapped (`writtenIn`), and prompts/context.ts says it once more at the end. NOTE_WORDS: what code itself writes.
 */
import type { MeetingLanguage } from "../../core/asr.js";
import { mostSpoken } from "../lang/meeting-language.js";

export interface NoteWords {
  /** Heading of the action items. The app finds them by it, or by what is under it once renamed (summary-edit.ts todoHeading). */
  todos: string;
  /** The line that stands for an empty action list. */
  noTodos: string;
  /** The group for what fits none of a structured template's groups. */
  other: string;
  /** Decisions of the part notes the combined note dropped, when no point is near in time. */
  restored: string;
  /** Before such a decision. */
  decided: string;
  /** Speaker labels of the two tracks. */
  me: string;
  them: string;
  /** A voice without a name, before its number (`labelsIn`). */
  unnamed: string;
}

export const NOTE_WORDS: Record<MeetingLanguage, NoteWords> = {
  vi: {
    todos: "Việc cần làm",
    noTodos: "- Không có việc cụ thể.",
    other: "Khác",
    restored: "Điều đã chốt khác",
    decided: "Chốt",
    me: "Tôi",
    them: "Họ",
    unnamed: "Người mới",
  },
  en: {
    todos: "Action items",
    noTodos: "- No action items.",
    other: "Other",
    restored: "Other decisions",
    decided: "Decided",
    me: "Me",
    them: "Them",
    unnamed: "Speaker",
  },
};

const UNNAMED = new RegExp(
  `^(?:${Object.values(NOTE_WORDS)
    .map((w) => w.unnamed)
    .join("|")}) (\\d+)$`,
);

/**
 * The labels of voices without a name in the language of the notes: "Người mới 1" / "Speaker 1". Set before the summary is
 * written and kept with it: naming the speaker later replaces exactly that label in the text (output/markdown.ts).
 */
export function labelsIn<T extends { label: string }>(speakers: readonly T[], language: MeetingLanguage): T[] {
  return speakers.map((s) => ({ ...s, label: s.label.replace(UNNAMED, `${NOTE_WORDS[language].unnamed} $1`) }));
}

/** Text of a heading, without its "#". */
export const isTodoHeading = (heading: string): boolean =>
  /^vi[eệ]c c[aầ]n l[aà]m/iu.test(heading.trim()) || /^action items$/iu.test(heading.trim());

export const isNoTodos = (line: string): boolean => Object.values(NOTE_WORDS).some((w) => w.noTodos === line.trim());

/** Language of a summary that exists, by the heading of its action items: every summary has one. Renamed by the user: by its words. */
export function noteLanguage(summary: string): MeetingLanguage {
  const lines = summary.split("\n").map((l) => l.trim());
  if (lines.some((l) => /^#{1,4}\s+action items$/iu.test(l) || l === NOTE_WORDS.en.noTodos)) return "en";
  if (lines.some((l) => isTodoHeading(/^#{1,4}\s+(.*)$/.exec(l)?.[1] ?? "") || l === NOTE_WORDS.vi.noTodos)) return "vi";
  return mostSpoken([{ text: summary }], "vi");
}

/** Vietnamese phrase of the prompts → what it is for English notes. Each is in a prompt (test/domain/note-language.test.ts). */
export const IN_ENGLISH: readonly (readonly [string, string])[] = [
  [
    "- Viết tiếng Việt. Giữ nguyên thuật ngữ tiếng Anh như người họp dùng, không dịch.",
    "- Viết TIẾNG ANH, kể cả khi transcript là tiếng Việt. Thuật ngữ thì dùng đúng như người họp dùng.",
  ],
  [
    "- Giữ nguyên thuật ngữ tiếng Anh, số liệu, tên như trong transcript. Không suy đoán.",
    "- Viết TIẾNG ANH, riêng hai dấu CHỐT: và VIỆC: thì giữ nguyên như dạng ở trên. Thuật ngữ, số liệu, tên như trong transcript. Không suy đoán.",
  ],
  ['"(không rõ)"', '"(unclear)"'],
  ['"(theo ghi chú)"', '"(from my notes)"'],
  ['"Tôi"', '"Me"'],
  ['"Họ"', '"Them"'],
  ['"Người mới <số>"', '"Speaker <số>"'],
  // What templates open a point with (prompts/templates.ts).
  ['"Đã làm:"', '"Done:"'],
  ['"Sẽ làm:"', '"Next:"'],
  ['"Vướng:"', '"Blocked:"'],
  ['"Giữ:"', '"Keep:"'],
  ['"Sửa:"', '"Change:"'],
  ['"Bỏ:"', '"Drop:"'],
];

/** A prompt for notes in `language`; "vi" = as it is. */
export function writtenIn(prompt: string, language: MeetingLanguage = "vi"): string {
  return language === "vi" ? prompt : IN_ENGLISH.reduce((s, [vi, en]) => s.replaceAll(vi, en), prompt);
}
