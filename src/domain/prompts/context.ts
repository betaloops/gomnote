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
}

const clean = (s: string) =>
  s
    .replace(/[<>]/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();

/** The <context> block ("" when there is nothing to say). */
export function contextBlock(c: PromptContext = {}): string {
  return languageBlock(c.language) + aboutBlock(c);
}

function languageBlock(language: MeetingLanguage = "vi"): string {
  if (language === "vi") return "";
  return (
    "\n\nNGÔN NGỮ: cuộc họp này nói tiếng Anh, transcript là tiếng Anh (không phải tiếng Việt như mô tả ở trên). " +
    "Khi sửa transcript thì giữ nguyên tiếng Anh, không dịch. Khi viết biên bản, tóm tắt thì vẫn viết bằng tiếng Việt."
  );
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
