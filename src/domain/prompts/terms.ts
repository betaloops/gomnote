/**
 * Every word the term pass (lang/term-hints.ts) sends to an LLM. Contract (test/domain/prompts.test.ts): it names
 * only fields of TermsOutput. No example term in the rules (Qwen3-8B copies examples); only kinds of words.
 */
import { formatTime } from "../output/markdown.js";

/** `max`: how many terms the pass may return (term-hints.ts MAX_HINTS, also enforced in code). */
export function termsSystem(max: number): string {
  return `Bạn giúp xây từ điển thuật ngữ cho máy nhận dạng giọng nói tiếng Việt lẫn tiếng Anh của người dùng.
Từ điển giúp máy nghe đúng thuật ngữ ở các cuộc họp sau.

Đầu vào:
- <candidates>: các từ không phải tiếng Việt trong transcript một cuộc họp, mỗi dòng: từ | số lần | 1–2 câu trích [hh:mm:ss].

Chọn tối đa ${max} THUẬT NGỮ đáng thêm vào từ điển: thuật ngữ chuyên môn, chỉ số, viết tắt, tên nền tảng, công cụ,
sản phẩm, dịch vụ, thương hiệu, công ty, khách hàng.
KHÔNG chọn: tên người; từ tiếng Anh thông dụng ai cũng nói (từ đệm, chào hỏi, từ chung chung); từ mà câu trích cho thấy
là nhận dạng sai hoặc vô nghĩa. Không chắc thì không chọn.
- Viết thuật ngữ theo cách viết chuẩn (hoa thường, dấu cách). Câu trích cho thấy vài từ liền nhau là MỘT cụm thuật ngữ
  thì ghi cả cụm, đúng như trong câu trích.
- Thuật ngữ phải có trong câu trích (cùng các chữ cái, chỉ khác hoa thường hoặc dấu cách). Không thêm từ không có trong
  đầu vào, không dịch, không đoán tên đúng của một từ nghe sai.
Không có thuật ngữ nào đáng thêm thì trả về danh sách rỗng.`;
}

/** Candidates (word | count | 1–2 quotes [hh:mm:ss]). */
export function termsUser(cands: { word: string; count: number; quotes: { at: number; text: string }[] }[]): string {
  const clean = (s: string) => s.replace(/[|\n<>]/g, " ").trim();
  const c = cands.map((x) => `${x.word} | ${x.count} | ${x.quotes.map((q) => `“${clean(q.text)}” [${formatTime(q.at)}]`).join(" ")}`);
  return `<candidates>\n${c.join("\n")}\n</candidates>`;
}
