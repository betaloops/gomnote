/**
 * What a prompt knows about who uses Gomnote and what this meeting is about. No built-in prompt names a domain
 * (app cho nhiều người dùng, mỗi người một lĩnh vực).
 * `about`: what the user wrote about themselves and their work (config profile.about, Cài đặt → Hồ sơ). Appended to
 * the system prompt; without it, the prompt is exactly the built-in one.
 */

import type { MeetingLanguage } from "../../core/asr.js";

/** Cap on `about` (characters): a few sentences, not a document. */
export const ABOUT_MAX = 600;

export interface PromptContext {
  about?: string;
  /** Language spoken in the meeting; the built-in prompts say Vietnamese, so only another one is added. */
  language?: MeetingLanguage;
  /** Language the notes are written in, for the passes that write them; the built-in prompts write Vietnamese. */
  write?: MeetingLanguage;
}

const clean = (s: string) =>
  s
    .replace(/[<>]/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();

/** The <context> block ("" when there is nothing to say). */
export function contextBlock(c: PromptContext = {}): string {
  return languageBlock(c) + aboutBlock(c);
}

const HEARD_ENGLISH =
  "Cuộc họp này nói tiếng Anh, transcript là tiếng Anh (không phải tiếng Việt như mô tả ở trên). " +
  "Khi sửa transcript thì giữ nguyên tiếng Anh, không dịch.";
const WRITE_VIETNAMESE = "Khi viết biên bản, tóm tắt thì vẫn viết bằng tiếng Việt.";
const WRITE_ENGLISH =
  "Viết kết quả bằng TIẾNG ANH, không viết tiếng Việt: tiêu đề, tên nhóm, tên chủ đề, mọi ý và mọi việc. " +
  'Chỉ giữ nguyên như đã cho: tên người, nhãn "Người mới <số>", và tên nhóm mà hướng dẫn đã đặt sẵn trong ngoặc kép.';

function languageBlock(c: PromptContext): string {
  const english = c.language === "en";
  const says = [
    english ? HEARD_ENGLISH : "",
    c.write === "en" ? WRITE_ENGLISH : english && c.write === "vi" ? WRITE_VIETNAMESE : "",
  ].filter(Boolean);
  return says.length ? `\n\nNGÔN NGỮ: ${says.join(" ")}` : "";
}

function aboutBlock(c: PromptContext): string {
  const about = clean(c.about ?? "").slice(0, ABOUT_MAX);
  if (!about) return "";
  return (
    `\n\nBối cảnh (chỉ để hiểu thuật ngữ, lĩnh vực và người đọc; mọi nội dung vẫn chỉ lấy từ đầu vào, ` +
    `không thêm hay đoán điều gì vì bối cảnh):\n<context>\nNgười dùng tự giới thiệu về mình và công việc: ${about}\n</context>`
  );
}

/** `system` with the context block appended. */
export function withContext(system: string, c?: PromptContext): string {
  return system + contextBlock(c);
}
