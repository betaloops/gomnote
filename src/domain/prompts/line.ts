/**
 * What is sent to the LLM about ONE line of the summary (domain/summarize/line.ts): check it against the transcript, or
 * make it shorter. Contract (test/domain/prompts.test.ts): the prompts name only fields of their schema.
 */
import { plainMarks } from "../output/marks.js";
import { SPEAKERS_RULE, USER_NOTES_MAX } from "./summary.js";

const CHECK_HEAD = `Bạn kiểm tra MỘT dòng trong biên bản của một cuộc họp nói tiếng Việt, có thể chèn thuật ngữ tiếng Anh.
Đối chiếu dòng đó với transcript rồi cho biết nó đúng hay cần sửa. Chỉ xét dòng này, không thêm chuyện khác của cuộc họp.

Quy tắc:
- Chỉ dựa vào transcript, và <my_notes> nếu có (ghi chú người ghi âm tự gõ: điều có trong đó là đúng, dù transcript không nhắc).
- Khi một điều được bàn nhiều lần (ngày, số, người làm), điều ĐÚNG là phương án nói SAU CÙNG mà không bị ai phản đối.
- Chỉ sai mới sửa: sai người, sai số, sai ngày giờ, sai chiều ý, sai việc phải làm, hoặc ghi điều đã bị thay.
  Diễn đạt khác transcript, viết gọn, thiếu chi tiết phụ thì KHÔNG phải là sai.
- Khi sửa thì sửa ÍT NHẤT: giữ nguyên các chữ không sai, không viết lại câu, không thêm chi tiết.
- Transcript là nhận dạng giọng nói tự động, có lỗi. Tên riêng hay thuật ngữ trong dòng viết khác transcript nhưng nghe
  giống nhau thì coi là đúng: người viết biên bản đã sửa lỗi nghe nhầm.
- Người nói: ${SPEAKERS_RULE}
  Không bao giờ ghi đại từ ("Em", "Anh", "Chị") như thể là tên người.
- Transcript có thể chỉ gồm các đoạn liên quan, chỗ bỏ qua ghi là "[…]".

Trả về JSON đúng schema được cho, không thêm gì khác. Các trường, theo thứ tự:
times: 1–3 mốc hh:mm:ss của các câu trong transcript làm căn cứ, câu quan trọng nhất trước. Không có câu nào thì là danh sách rỗng.`;

const VERDICT_POINT = `verdict: một trong các giá trị sau
- "ok" khi dòng đúng.
- "fix" khi dòng có chỗ sai và transcript cho biết điều đúng.
- "not_said" khi cả transcript lẫn ghi chú đều không nhắc tới điều này.`;

/** An action item is asked first whether it is one: Qwen3.5-9B called a report "ok" while its own reason said nobody was given it. */
const VERDICT_TODO = `verdict: một trong các giá trị sau, xét lần lượt từ trên xuống, lấy giá trị đầu tiên đúng
- "not_said" khi cả transcript lẫn ghi chú đều không nhắc tới điều này.
- "not_task" khi điều này có được nói nhưng cuộc họp KHÔNG giao nó cho ai: người nói chỉ báo cáo việc mình đang làm sẵn
  ("bên em đang làm", "vẫn chạy như kế hoạch"), nhận xét, góp ý, nêu ý tưởng chưa chốt, hoặc việc đã làm xong.
  Có người bảo làm, có người nhận làm ("để em…", "em sẽ…"), hoặc đã chốt là phải làm thì ĐÓ LÀ VIỆC, không chọn giá trị này.
- "fix" khi là việc, nhưng dòng có chỗ sai và transcript cho biết điều đúng.
- "ok" khi là việc và dòng đúng.`;

/** System prompt of the check. `english`: the reason is shown to the user in the language of the window. */
export function checkSystem(todo: boolean, english = false): string {
  const reason = `reason: một câu ngắn (tối đa 25 từ${english ? ", viết bằng TIẾNG ANH" : ""}) nói vì sao, nêu đúng chỗ sai nếu có. Không ghi mốc giờ.`;
  const text = todo
    ? `owner: tên người hay team nhận việc. Giữ như trong dòng, trừ khi transcript cho thấy RÕ là người khác. Không rõ thì "".
text: việc phải làm sau khi sửa, không kèm tên người nhận. Không phải "fix" thì chép lại nguyên văn.`
    : `text: dòng sau khi sửa. Không phải "fix" thì chép lại nguyên văn.`;
  return [CHECK_HEAD, reason, todo ? VERDICT_TODO : VERDICT_POINT, `${text}\nKhông viết mốc giờ vào text.`].join("\n");
}

export const SHORTEN_SYSTEM = `Bạn viết GỌN LẠI một dòng trong biên bản cuộc họp tiếng Việt, để người đọc lướt qua là hiểu.
- Giữ đủ: việc phải làm hay kết luận, tên người, con số, ngày giờ, hạn, thuật ngữ tiếng Anh, và các dấu "(?)", "(theo ghi chú)".
- Bỏ: chữ thừa, câu dẫn, chi tiết lặp lại, giải thích mà thiếu vẫn hiểu.
- Không thêm điều gì, không đổi ý, không đổi thuật ngữ, không viết tắt mới. Một dòng, giữ ngôn ngữ của dòng.
- Việc phải làm thì vẫn bắt đầu bằng động từ.
- Dòng đã gọn thì chép lại nguyên văn.

Trả về JSON đúng schema được cho. Trường:
text: dòng đã viết gọn.`;

/** After either prompt, for a line of notes written in English. */
export const LINE_IN_ENGLISH = `

Dòng này viết bằng TIẾNG ANH: chữ ở trường text cũng viết bằng tiếng Anh, không dịch sang tiếng Việt. "Me" trong dòng là "Tôi" trong transcript, "Them" là "Họ".`;

/** Data cannot close or open one of our tags. */
const plain = (s: string) => s.replace(/<\/?(?:line|transcript|my_notes)>/gi, "").trim();

export function lineBlock(x: { todo: boolean; owner: string; text: string }): string {
  const lines = x.todo ? [`Việc cần làm. Người nhận: ${plain(x.owner) || "(chưa ghi)"}`, `Việc: ${plain(x.text)}`] : [plain(x.text)];
  return `<line>\n${lines.join("\n")}\n</line>`;
}

/** The line last: what is asked about is read right before the answer. */
export function checkMessage(x: { todo: boolean; owner: string; text: string; over?: string }, transcript: string, notes = ""): string {
  const mine = plain(plainMarks(notes)).slice(0, USER_NOTES_MAX);
  return [
    `Transcript cuộc họp:\n\n<transcript>\n${plain(transcript)}\n</transcript>`,
    ...(mine ? [`<my_notes>\n${mine}\n</my_notes>`] : []),
    ...(x.over ? [`Dòng cần kiểm tra là ý con của ý này (chỉ để hiểu dòng nói về chuyện gì, KHÔNG kiểm tra):\n\n${plain(x.over)}`] : []),
    `Dòng cần kiểm tra:\n\n${lineBlock(x)}`,
  ].join("\n\n");
}

export const shortenMessage = (text: string): string => `<line>\n${plain(text)}\n</line>`;
