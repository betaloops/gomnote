/**
 * Every word the meeting-context guess (lang/meeting-context.ts) sends to an LLM: what the meeting is about, from its
 * first minutes, for the whisper prompt (tầng 1). Contract (test/domain/prompts.test.ts): names only fields of
 * ContextOutput. No example topic or term in the rules (small models copy examples).
 */
import { formatTime } from "../output/markdown.js";
import { plainMarks } from "../output/marks.js";

export const CONTEXT_SYSTEM = `Bạn đọc vài phút đầu transcript một cuộc họp (tiếng Việt lẫn thuật ngữ tiếng Anh, do máy nhận dạng nên có chữ nghe sai)
và cho biết cuộc họp nói về gì. Kết quả được đặt vào câu gợi ý cho máy nhận dạng giọng nói, để nó nghe đúng phần còn lại.

Đầu vào:
- <transcript>: mỗi dòng [hh:mm:ss] câu nói.
- <terms>: thuật ngữ đã nhận ra trong transcript, mỗi dòng: thuật ngữ | số lần nghe thấy.
- <folder>: thư mục người dùng xếp cuộc họp vào (có thể trống).

Trả về JSON:
- contexts: 1–3 phương án cho biết cuộc họp nói về gì, phương án khả dĩ nhất trước. Mỗi phương án:
  - topic: cụm từ tiếng Việt ngắn, 6–10 từ: loại cuộc họp, rồi việc/sản phẩm/dự án/khách hàng đang bàn.
    Không bắt đầu bằng chữ "họp" hay "cuộc họp". Không có tên người. Chỉ dùng từ tiếng Việt thông dụng và tên riêng hoặc thuật ngữ được
    nhắc nhiều lần trong transcript hay có trong <terms>; không dùng một chữ lạ chỉ xuất hiện một lần (thường là nghe sai).
  - score: từ 0 đến 1, mức chắc chắn phương án này đúng. Các phương án phải khác nhau thật sự, không chỉ đổi vài chữ.
- terms: tối đa 6 thuật ngữ trong <terms> mà cuộc họp đang thật sự bàn tới. Mỗi thuật ngữ:
  - term: chép đúng như trong <terms>, không thêm thuật ngữ ngoài danh sách.
  - score: từ 0 đến 1, mức chắc chắn cuộc họp đang bàn về nó (không phải chữ nghe sai hay nhắc qua).
- sure: true khi transcript đủ rõ để biết cuộc họp nói về gì; false khi còn đang chào hỏi, chờ người, hay nói chuyện ngoài lề.`;

/**
 * Appended to CONTEXT_SYSTEM when the app also asks which summary template fits (docs/design/summary-templates.md
 * "Template suggestion"); without it (gomnote-lab `live-context`) the prompt and the answer are as before.
 */
export const CONTEXT_TEMPLATE_RULE = `
Thêm:
- <templates>: các mẫu tóm tắt người dùng có, mỗi dòng: id | tên | khi nào dùng.
- template: id của mẫu trong <templates> hợp rõ ràng với loại cuộc họp này (cách cuộc họp diễn ra, không chỉ chủ đề);
  chuỗi rỗng khi không mẫu nào hợp rõ ràng hoặc chưa chắc.`;

/** Appended when the user typed notes ("Ghi chú của tôi") during the meeting. */
export const CONTEXT_NOTES_RULE = `
Thêm:
- <notes>: ghi chú người dùng tự gõ cho cuộc họp này, có thể rất ngắn hoặc chỉ ghi một phần. Dùng cùng <transcript> để biết cuộc họp
  nói về gì và để xét sure. Chữ do người gõ nên tên riêng, thuật ngữ trong đó viết đúng: được dùng trong topic dù transcript ít nhắc tới.
  Chỗ nào ghi chú không khớp với transcript thì theo transcript.`;

/** Appended when an earlier guess is on offer and the user has not picked: an option still right must not be reworded. */
export const CONTEXT_PREVIOUS_RULE = `
Thêm:
- <previous>: các phương án đã đưa ra lúc transcript còn ngắn hơn, mỗi dòng: topic | score. Người dùng chưa chọn phương án nào.
  Giờ transcript dài hơn, hãy xét lại trên toàn bộ. Phương án cũ vẫn đúng thì chép lại y nguyên topic, chỉ chấm lại score;
  phương án cũ sai hoặc quá chung chung thì thay bằng phương án đúng hơn.`;

/** A summary template as the guess sees it. */
export interface TemplateChoice {
  id: string;
  name: string;
  hint: string;
}

/**
 * The transcript so far (one line a segment), the terms found in it, the folder's name, the templates to choose from,
 * the user's notes and the options offered before.
 */
export function contextUser(
  lines: { at: number; text: string }[],
  terms: { term: string; count: number }[],
  folder: string,
  templates?: readonly TemplateChoice[],
  more: { notes?: string; previous?: readonly { topic: string; score: number }[] } = {},
): string {
  const clean = (s: string) => s.replace(/[|\n<>]/g, " ").trim();
  return [
    `<transcript>\n${lines.map((l) => `[${formatTime(l.at)}] ${clean(l.text)}`).join("\n")}\n</transcript>`,
    `<terms>\n${terms.map((t) => `${clean(t.term)} | ${t.count}`).join("\n")}\n</terms>`,
    `<folder>${clean(folder)}</folder>`,
    ...(templates?.length
      ? [`<templates>\n${templates.map((t) => `${clean(t.id)} | ${clean(t.name)} | ${clean(t.hint)}`).join("\n")}\n</templates>`]
      : []),
    ...(more.notes ? [`<notes>\n${plainMarks(more.notes).replace(/[<>]/g, " ").trim()}\n</notes>`] : []),
    ...(more.previous?.length ? [`<previous>\n${more.previous.map((p) => `${clean(p.topic)} | ${p.score}`).join("\n")}\n</previous>`] : []),
  ].join("\n\n");
}
