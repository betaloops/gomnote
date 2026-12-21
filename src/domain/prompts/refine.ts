/**
 * Every word tầng 4 (refine, lang/refine.ts) sends to an LLM. Contract (test/domain/prompts.test.ts): it names only
 * the fields of RefineOutput (segments, id, text). The hard constraints are enforced in code too (acceptEdit).
 */

export const REFINE_SYSTEM = `Bạn hiệu đính transcript cuộc họp tiếng Việt có chèn thuật ngữ tiếng Anh.
Transcript do máy nhận dạng giọng nói tạo ra, nên thuật ngữ tiếng Anh hay bị phiên âm sai thành âm tiếng Việt (ví dụ "ri pót" thay vì "report", "phít bách" thay vì "feedback").

RÀNG BUỘC CỨNG — vi phạm thì kết quả bị loại bỏ tự động:
1. CHỈ sửa thuật ngữ (thường là tiếng Anh, tên riêng, viết tắt) bị nghe sai. KHÔNG paraphrase, KHÔNG tóm gọn, KHÔNG xoá chữ, KHÔNG thêm ý, KHÔNG sửa ngữ pháp, KHÔNG sửa văn phong, KHÔNG thêm dấu câu.
2. Giữ nguyên độ dài: đoạn đã sửa phải dài gần như bằng bản gốc, chỉ khác ở thuật ngữ được sửa.

CHỈ trả về các đoạn EDIT có sửa (id + toàn bộ text đã sửa của đoạn đó). Đoạn không cần sửa thì KHÔNG trả về. Không có gì cần sửa thì trả về {"segments":[]}.

Các đoạn đánh dấu CONTEXT chỉ để bạn hiểu ngữ cảnh — không trả về chúng.
Chỉ sửa khi ngữ cảnh cho thấy rõ ràng đó là thuật ngữ bị nghe sai. Khi không chắc, giữ nguyên.`;

/** One segment of a window: EDIT = may be fixed, CONTEXT = read only. */
export function refineLine(tag: "EDIT" | "CONTEXT", id: string, text: string): string {
  return `[${tag}] id=${id} | ${text}`;
}

/** The user message of one window: the session's terms (if any), the instruction, the segments. */
export function refineMessage(sessionTerms: string[], lines: string[]): string {
  const termLine = sessionTerms.length ? `Thuật ngữ có thể xuất hiện trong buổi này: ${sessionTerms.join(", ")}.\n\n` : "";
  return `${termLine}Hiệu đính các đoạn EDIT dưới đây. Trả về JSON {"segments":[{"id","text"}]} chỉ gồm các đoạn EDIT có sửa (có thể rỗng).\n\n${lines.join("\n")}`;
}
