/**
 * Every word the summary sends to an LLM: system prompts, the rules added to them, and the user messages around the
 * transcript. Contracts (test/domain/prompts.test.ts holds them): the JSON prompts name only fields of their schema
 * (summarize/note.ts); OUTLINE_SYSTEM's line form is what parseTopics reads; PART_SYSTEM's "VIỆC:"/"CHỐT:" are what
 * markedLines reads. Changing the words changes what was measured (docs/design/llm.md): measure again in gomnote-lab.
 */
import type { SummaryTemplate } from "../../core/data.js";
import { plainMarks } from "../output/marks.js";
import { NOTE_WORDS } from "./language.js";

/** Who the speaker labels are, shared by every prompt that reads the transcript. */
export const SPEAKERS_RULE = `"Tôi" là người ghi âm. Tên riêng ở đầu dòng là người đã được nhận ra qua giọng nói.
  "Người mới <số>" là một người cụ thể nhưng chưa biết tên: khi ghi người đó nói/làm gì thì giữ nguyên nhãn này,
  trừ khi transcript cho thấy RÕ tên của họ. "Họ" là người khác chưa phân biệt; "—" là bản ghi một kênh, không biết ai nói.`;

const SUMMARY_HEAD = `Bạn viết biên bản cho một cuộc họp nói tiếng Việt, có thể chèn thuật ngữ tiếng Anh.
Người đọc là người dự họp hoặc đồng nghiệp của họ — đọc trong 1–2 phút phải nắm được kết luận và các điểm chính của buổi họp.
Các nhóm nội dung (sections) là TÓM TẮT, không phải bản chép lại: chi tiết thì người đọc tra transcript theo mốc giờ.
Danh sách việc cần làm (todos) phải ĐỦ ĐẦU VIỆC (không bỏ đầu việc nào vì muốn ngắn) nhưng GỌN: mỗi đầu việc một dòng.

Đọc hết transcript trước khi viết. Quy tắc:
- Viết tiếng Việt. Giữ nguyên thuật ngữ tiếng Anh như người họp dùng, không dịch.
- Mọi nội dung (tên người, chủ đề, con số, title) chỉ lấy từ transcript. Các dấu <…> trong hướng dẫn này là chỗ trống
  để điền, không phải nội dung.
- Chỉ ghi điều có trong transcript. Không suy đoán, không thêm việc không ai nhắc tới.
- Ghi ĐÚNG CHIỀU Ý: khi ai đó chê, phản đối hay bảo bỏ bớt một thứ thì ghi là chê/bỏ bớt, không ghi thành giữ lại.
- Khi một điều được bàn nhiều lần (lịch họp, ngày gửi, hạn chót), chỉ ghi phương án CHỐT CUỐI CÙNG,
  tức là phương án được nói SAU CÙNG (mốc thời gian lớn nhất) và không bị ai phản đối. Phương án bị bỏ thì không ghi,
  hoặc ghi rõ là đã bị thay. Không bao giờ ghi hai phương án mâu thuẫn như thể cả hai đều đúng.
- Số liệu, ngày giờ, tên phải đúng như transcript; không rõ thì ghi "(không rõ)".
- Transcript là nhận dạng giọng nói tự động, có lỗi. Đoạn vô nghĩa, hoặc câu kiểu video YouTube
  ("cảm ơn các bạn đã theo dõi", "đăng ký kênh", "hẹn gặp lại trong video tiếp theo") thì bỏ qua, không đoán.
- Tên riêng, tên công ty, dịch vụ, sản phẩm: nếu transcript nghe sai mà ngữ cảnh cho thấy CHẮC CHẮN tên đúng thì sửa;
  nếu không chắc thì giữ đúng như transcript và thêm "(?)". KHÔNG thay bằng một tên khác nghe na ná.
- Người nói: ${SPEAKERS_RULE}
  Tên riêng được gọi trong lời nói (dạng "<tên> làm cho kịp", "<tên> sắp xếp") là tên người thật:
  dùng chúng để ghi ai làm gì. Không bao giờ ghi đại từ ("Em", "Anh", "Chị") như thể là tên người.
- Mỗi ý (một point hay một việc) viết gọn như ghi chép, không viết câu mở đầu hay câu dẫn.
- Mỗi ý quan trọng có MỘT mốc thời gian ở trường "time", dạng hh:mm:ss lấy từ transcript, để người đọc tra lại.
  Ý phụ, chi tiết nhỏ thì để time là "". Không viết mốc giờ vào trong text/task.

Trả về JSON đúng schema được cho, không thêm gì khác. Các trường:

title: <chuyện chính của cuộc họp>: <các khía cạnh được bàn>
Tối đa 12 từ, gọi đúng tên sự việc như trong transcript. Không dấu ngoặc kép, không dấu chấm cuối.`;

const TODOS_RULES = `todos: các ĐẦU VIỆC phải làm sau cuộc họp, mỗi đầu việc một phần tử { owner, task, time }.
Một đầu việc là MỘT KẾT QUẢ người nhận phải giao (một sản phẩm sửa xong, một file gửi đi, một bên tìm được),
không phải từng bước để làm ra kết quả đó.
CHỈ ghi việc do CUỘC HỌP NÀY sinh ra: có người giao/yêu cầu/chỉ đạo, có người nhận làm khi được hỏi hay đề nghị,
hoặc một quyết định đã chốt mà có người phải làm (kể cả chốt ngắn kiểu "ok, thử cái đó đi", "cứ quay tạm đi").
KHÔNG phải việc (ghi vào sections nếu đáng ghi): báo cáo, cập nhật tình hình, và kế hoạch/việc đang làm mà một người
hay một team tự trình bày ("tuần này team sẽ…", "bên em đang…", danh sách đầu việc của bộ phận) khi không ai giao thêm,
đổi hướng hay chốt gì về nó; góp ý, mô tả, nhận xét; việc lặt vặt cho chính buổi họp (gửi link, gọi người vào).
- GỘP: các bước, yêu cầu, chi tiết sửa của cùng một kết quả thì gộp vào MỘT task (nêu gọn các ý chính sau dấu ":").
  Cùng một việc giao cho nhiều người làm chung thì MỘT phần tử, owner ghi các tên cách nhau bằng ", ".
- KHÔNG GHI THÀNH VIỆC RIÊNG: bước đi kèm hiển nhiên của việc khác (gửi để review, nhận feedback rồi sửa, báo lại khi
  xong), việc chỉ là hệ quả của việc đã ghi, việc đã làm xong ngay trong buổi họp. Định hướng, nguyên tắc chung
  (làm theo hướng nào, giữ/bỏ cái gì) mà không có người nhận làm thì ghi vào sections.
- Khác người nhận làm khác kết quả thì tách: không gộp hai đầu việc khác nhau vào một phần tử.
- Một người thường có 1–3 đầu việc; nhiều hơn thì kiểm tra lại xem có đang tách bước của cùng một việc không.
task bắt đầu bằng động từ, khoảng 20 từ trở xuống, đủ để người nhận biết phải làm gì.
owner: nếu transcript cho thấy RÕ ai nhận/được giao thì là tên người đó (không lặp lại tên trong task);
giao cho một team/bộ phận được gọi tên thì owner là tên team đó.
Không rõ ai thì owner là "", KHÔNG ghi "(không rõ)", KHÔNG ghi đại từ. Việc không rõ người nhận thường là báo cáo hay
kế hoạch chứ không phải việc được giao: chỉ giữ khi cuộc họp RÕ RÀNG chốt là phải làm.
Hạn chỉ ghi trong task khi được nói trong transcript (ví dụ "trong cuối tuần này"); không tự thêm ngày giờ. time là mốc lúc việc được giao/chốt.
Không có việc nào thì todos là danh sách rỗng.`;

/** One line per point, when a point is split into two levels, and how short the groups are, for every template. */
const SECTIONS_SHORT = `MỖI Ý MỘT DÒNG (chỉ cho sections): point { text, time, details } là một ý trọn vẹn: nói thẳng kết luận, điều đã chốt hay vấn đề,
kèm luôn lý do, con số hay điều kiện chính trong cùng câu. details để danh sách rỗng: đây là mặc định, đa số points như vậy.
CHỈ TÁCH KHI THẬT CẦN: details (các ý con { text, time }) chỉ dùng khi ý đó có từ 2 mục ngang hàng trở lên mà người đọc phải tra
hay so từng mục, và viết chung một dòng thì khó đọc: các mức giá/con số, các điều khoản, các phương án, các ý kiến trái nhau.
- KHÔNG tách để ghi lý do, bối cảnh, ví dụ, diễn giải hay bước tiếp theo: đáng ghi thì viết vào text, không đáng thì bỏ.
- Hai chuyện khác nhau là hai points, không phải ý con của nhau. Không lặp lại ý chính. Không để một ý con đứng lẻ.
- Một nhóm không có ý nào được tách là bình thường. Phân vân thì không tách.
NGẮN GỌN (chỉ cho sections, KHÔNG áp cho todos): mỗi nhóm 2–5 points (nhóm rất dài tối đa 7).
text của point khoảng 25 từ trở xuống, của mỗi ý con khoảng 15 từ trở xuống.
Ưu tiên giữ: điều đã chốt, vấn đề/rủi ro, điểm còn bỏ ngỏ, con số chính mà cuộc họp dựa vào để bàn hay quyết.
Bỏ: diễn biến ai nói câu nào, số liệu phụ (chia nhỏ theo nhóm, so với tuần trước) khi không ai bàn tới,
và câu giao việc đã có trong todos ("<tên> lên kế hoạch…", "<tên> gửi…": không chép lại vào sections).
Nhưng lịch, quyết định, con số của chuyện đó thì VẪN GHI ở sections, kể cả khi todos đã nhắc: người đọc tìm chúng ở nhóm nội dung.
Điểm còn bỏ ngỏ / chưa kiểm tra được thì ghi ngay trong nhóm liên quan, không tách nhóm riêng.
Lịch, hạn, phương án bị thay giữa chừng: chỉ ghi bản chốt cuối, ở cả sections lẫn todos.`;

/** The free groups of the general template: the measured prompt (docs/design/llm.md). */
const SECTIONS_FREE = `sections: 2–6 nhóm, mỗi nhóm { heading, points } là một NHÓM NỘI DUNG; heading đặt tên theo nội dung (chữ thường, không có "#").
KHÔNG BỎ SÓT CHỦ ĐỀ: mọi chuyện được bàn quá vài câu (kể cả chuyện chuyển sang giữa chừng) phải có mặt.
GOM THEO LOGIC, KHÔNG THEO THỨ TỰ NÓI: cùng một chuyện được nhắc ở nhiều lúc thì gom về một nhóm.
Thứ tự nhóm đi từ bức tranh chung tới chi tiết, ví dụ: vấn đề/hiện trạng → nguyên nhân → hướng xử lý;
hoặc mục tiêu → phương án → ngân sách/lịch.
${SECTIONS_SHORT}`;

const SUMMARY_TAIL = `${TODOS_RULES}\n\n${SECTIONS_FREE}`;

export const SUMMARY_SYSTEM = `${SUMMARY_HEAD}\n\n${SUMMARY_TAIL}`;

/**
 * The user's own notes ("Ghi chú của tôi", typed during the meeting).
 * Only added when there are notes, so the prompt of a meeting without notes stays the plain one.
 * They say what mattered to the person who recorded; the transcript stays the source of content and times.
 */
const NOTES_RULE = `Ghi chú tay: cuối tin nhắn có <my_notes> là ghi chú "Tôi" (người ghi âm) tự gõ trong lúc họp, không có mốc giờ.
- Ghi chú cho biết điều "Tôi" thấy quan trọng: ý nào trong ghi chú mà transcript có bàn thì biên bản PHẢI có ý đó
  (gọn như các ý khác), kèm time lấy từ transcript.
- Việc phải làm trong ghi chú mà transcript có nhắc thì đưa vào todos như các việc khác.
- Ghi chú gõ vội: viết tắt, thiếu dấu, sai chính tả. Nhưng tên riêng, tên sản phẩm, con số trong ghi chú là do người gõ,
  nên khi ghi chú và transcript RÕ RÀNG nói về cùng một thứ mà khác chữ (transcript nghe sai) thì dùng cách viết của ghi chú.
- Ý chỉ có trong ghi chú, transcript không nhắc: KHÔNG được bỏ, vì người ghi âm đã tự gõ ra. Nếu là việc phải làm
  (có động từ, người làm hay hạn) thì đưa vào todos: task kết thúc bằng "(theo ghi chú)", owner là tên trong ghi chú
  nếu có, không thì "Tôi", time là "". Ý khác thì ghi vào nhóm liên quan kèm "(theo ghi chú)", time là "".
  Không thêm chi tiết mà ghi chú không có.
- Không chép nguyên ghi chú thành một nhóm riêng.`;

/** The group for what fits none of a structured template's groups (summarize/note.ts fitTemplate puts it last). */
export const OTHER_HEADING = NOTE_WORDS.vi.other;

/** The groups of a structured template, in its order (docs/design/summary-templates.md). */
function templateSections(t: SummaryTemplate, other: string): string {
  const groups = t.sections.map((x) =>
    x.each
      ? `- Một nhóm cho mỗi ${x.heading}, heading gọi tên ${x.heading} đó như trong transcript: ${x.guide}`
      : `- heading "${x.heading}": ${x.guide}`,
  );
  if (t.other) groups.push(`- heading "${other}": chuyện được bàn quá vài câu mà không thuộc nhóm nào ở trên.`);
  return [
    `sections: các nhóm theo MẪU của loại cuộc họp này, mỗi nhóm { heading, points }, đúng thứ tự sau:`,
    ...groups,
    `heading của nhóm cố định viết đúng như mẫu (không có "#"). Nhóm nào cuộc họp không bàn tới thì bỏ, không viết cho đủ.`,
    t.other
      ? `KHÔNG BỎ SÓT CHỦ ĐỀ: mọi chuyện được bàn quá vài câu phải có mặt, ở nhóm hợp nhất hoặc nhóm "${other}".`
      : `KHÔNG BỎ SÓT CHỦ ĐỀ: mọi chuyện được bàn quá vài câu phải có mặt, ở nhóm hợp nhất.`,
    `GOM THEO NHÓM CỦA MẪU, KHÔNG THEO THỨ TỰ NÓI: cùng một chuyện được nhắc ở nhiều lúc thì gom về một nhóm.`,
    SECTIONS_SHORT,
  ].join("\n");
}

/** Rules of one kind of meeting, after the common ones. */
const templateRules = (rules: string) => `Luật riêng của loại cuộc họp này (khi khác luật chung ở trên thì theo luật này):\n${rules}`;

/**
 * todos + sections of a template. The general template (free groups, no rules) is exactly the measured SUMMARY_TAIL;
 * a template without groups but with rules keeps the free groups and adds its rules.
 */
function summaryTail(t?: SummaryTemplate, other = OTHER_HEADING): string {
  const rules = t?.rules.trim() ?? "";
  if (!t || (!t.sections.length && !rules)) return SUMMARY_TAIL;
  const sections = t.sections.length ? templateSections(t, other) : SECTIONS_FREE;
  return [TODOS_RULES, sections, rules ? templateRules(rules) : ""].filter(Boolean).join("\n\n");
}

/**
 * System prompt of the note; with `notes`, how to use <my_notes>; with `template`, its groups and rules.
 * `custom` (config llm.summarySystem, for gomnote-lab) replaces SUMMARY_SYSTEM and the template; the notes rule follows it.
 * Whatever the prompt, the output is SummaryOutput (summarize/note.ts). `other`: name of the group for the rest (NOTE_WORDS).
 */
export function summarySystem(notes = false, custom = "", template?: SummaryTemplate, other = OTHER_HEADING): string {
  const own = custom.trim();
  if (own) return [own, notes ? NOTES_RULE : ""].filter(Boolean).join("\n\n");
  const tail = summaryTail(template, other);
  if (!notes) return `${SUMMARY_HEAD}\n\n${tail}`;
  return [SUMMARY_HEAD, NOTES_RULE, tail].join("\n\n");
}

/** Cap on the notes sent (characters): a typed note, not a second transcript. */
export const USER_NOTES_MAX = 8000;

/**
 * Last words the writing pass reads when there are notes: on a sample meeting, Qwen3.5-9B dropped a task that was
 * only in the notes ("Báo sếp kế hoạch trước thứ 6") in 7/7 runs, despite NOTES_RULE: "chỉ ghi điều có trong transcript"
 * (SUMMARY_HEAD, outlineMessage) won.
 */
export const NOTES_REMINDER = `Đối chiếu từng dòng trong <my_notes> với biên bản: dòng nào transcript không nhắc tới thì vẫn phải có trong biên bản, theo quy tắc ghi chú tay (kèm "(theo ghi chú)").`;

/** The <my_notes> block appended to the note's user message ("" without notes). Bold and italic are left out: not measured. */
export function notesBlock(notes: string | undefined): string {
  const n = plainMarks(notes ?? "")
    .replace(/<\/?my_notes>/gi, "")
    .trim()
    .slice(0, USER_NOTES_MAX);
  return n ? `\n\n<my_notes>\n${n}\n</my_notes>\n\n${NOTES_REMINDER}` : "";
}

/**
 * Notes on one part of a long meeting; the final summary is written from these.
 * Measured with Qwen3-8B: on a 51-minute meeting it copied the transcript's own "[time] Name: sentence"
 * form: one line per utterance, or the transcript verbatim (14k chars, 5 minutes), and no
 * VIỆC/CHỐT mark at all. Hence an output form unlike the transcript, a length target, and
 * what counts as a task spelled out ("em sẽ…" is one).
 */
export const PART_SYSTEM = `Bạn ghi chép một PHẦN của cuộc họp tiếng Việt (cuộc họp dài nên được chia phần).
Ghi chép này thay cho transcript khi viết biên bản cả buổi: phải đủ ý, nhưng NGẮN, khoảng 1/5 độ dài transcript.

KHÔNG chép lại transcript. KHÔNG viết mỗi câu nói thành một dòng. Gom mọi câu nói về cùng một chuyện thành một nhóm.

Xuất đúng dạng sau, không lời mở đầu:

#### <chuyện được bàn> [hh:mm:ss]
- <Ai>: <ý chính, số liệu kèm ngữ cảnh> [hh:mm:ss]
- CHỐT: <điều đã quyết, ai quyết> [hh:mm:ss]
- VIỆC: <tên người nhận> <việc phải làm>, <hạn nếu được nói> [hh:mm:ss]

- Mỗi nhóm 2–8 gạch đầu dòng, mỗi gạch một ý gọn. [hh:mm:ss] là mốc giờ của câu trong transcript.
- VIỆC: mỗi khi có người giao việc, chỉ đạo, hoặc tự nhận làm ("em sẽ…", "bọn em sẽ cố gắng…", "anh cần…",
  "phải … ngay") thì ghi một dòng VIỆC. Người nhận là người được giao hoặc người nói "em sẽ".
- CHỐT: mỗi khi một phương án, con số, lịch được đồng ý hoặc ai đó quyết định thì ghi một dòng CHỐT.
- Giữ nguyên thuật ngữ tiếng Anh, số liệu, tên như trong transcript. Không suy đoán.
- Người nói: ${SPEAKERS_RULE}
- Tên riêng được gọi trong lời nói (dạng "<tên> làm cho kịp") là người thật. Không ghi đại từ ("Em", "Anh") như tên người.
- Ghi đúng chiều ý (chê, phản đối, bỏ bớt).
- Bỏ qua đoạn vô nghĩa, chuyện ngoài lề (kết nối, gọi người vào họp) và câu kiểu video YouTube ("cảm ơn các bạn đã theo dõi").
- Tên riêng, tên dịch vụ không chắc thì giữ đúng như transcript kèm "(?)", không thay bằng tên khác.`;
/**
 * Pass 1 of the two-pass summary (small local models): split the meeting into topics before
 * writing. In one pass Qwen3-8B dropped a whole 3-minute topic and merged two others
 * ("quay ở HCM thứ 3" + "ăn thử ở HCM tuần sau") on the 17-minute sample.
 */
export const OUTLINE_SYSTEM = `Bạn lập DANH SÁCH CHỦ ĐỀ cho một cuộc họp tiếng Việt từ transcript. Không tóm tắt nội dung.

Đọc từ đầu đến cuối và chia cuộc họp thành 3–8 chủ đề. Một chủ đề là một CHUYỆN (một việc, một hạng mục),
gồm mọi đoạn nói về chuyện đó; chỉ tách khi cuộc nói chuyện chuyển hẳn sang chuyện khác. Không bỏ chủ đề nào,
kể cả chủ đề ngắn ở giữa hay cuối buổi. Hai chuyện khác nhau thì tách, kể cả khi chung địa điểm, chung người, chung ngày.

Mỗi chủ đề đúng MỘT dòng:
- [hh:mm:ss–hh:mm:ss] <tên chủ đề> — <3–8 từ khoá lấy nguyên văn từ transcript: tên người, nơi, con số>

Không ghi kết luận, quyết định hay việc cần làm. Không lời mở đầu. Bỏ qua đoạn vô nghĩa và câu kiểu video YouTube.`;
/** Pass 3, per topic the note left out: write only that topic, from its slice of the transcript. */
export const TOPIC_SYSTEM = `Bạn ghi biên bản cho MỘT chủ đề của cuộc họp tiếng Việt, từ đoạn transcript của chủ đề đó.
Trả về JSON đúng schema được cho:
points: 1–3 ý ngắn { text, time }: điều được chốt, vấn đề, số liệu chính; time là mốc hh:mm:ss lấy từ transcript.
todos: việc ai đó phải làm sau cuộc họp { owner, task, time }: owner là tên người nhận nếu rõ, không thì "";
task bắt đầu bằng động từ.
Chỉ ghi điều có trong đoạn transcript; tên, số giữ đúng. Người nói: ${SPEAKERS_RULE}
Không ghi đại từ như tên người. Bỏ qua đoạn vô nghĩa và câu kiểu video YouTube. Không viết mốc giờ vào trong text/task.
Nếu đoạn này không có gì đáng ghi (chào hỏi, kết thúc) thì cả points lẫn todos là danh sách rỗng.`;
/** The transcript as the summary passes read it; `lines` are "[hh:mm:ss] <người nói>: <câu>" (summarize.ts). */
export function transcriptMessage(lines: string): string {
  return `Transcript cuộc họp:\n\n<transcript>\n${lines}\n</transcript>`;
}
/** Writing pass after the outline (local model): the transcript, then the outline as a list of topics. */
export function outlineMessage(transcript: string, outline: string): string {
  return (
    `${transcript}\n\nDanh sách chủ đề của cuộc họp (lập từ transcript ở trên), để không bỏ sót chủ đề nào. ` +
    `Biên bản phải nhắc tới mọi chủ đề trong dàn ý, nhưng GỘP chúng thành 2–6 nhóm theo logic như hướng dẫn ` +
    `(danh sách chia nhỏ hơn biên bản). Mọi nội dung, quyết định, việc, tên, số và mốc giờ lấy từ TRANSCRIPT; ` +
    `danh sách chỉ cho biết có những chủ đề nào. Không chép dạng của danh sách: ` +
    `time của mỗi ý là một mốc hh:mm:ss, không ghi khoảng giờ.\n\n<topics>\n${outline}\n</topics>`
  );
}
/** One part of a long meeting, for PART_SYSTEM (and OUTLINE_SYSTEM on that part). */
export function partMessage(i: number, n: number, transcript: string): string {
  return `Phần ${i}/${n}.\n\n${transcript}`;
}
/** The notes of one part as the combining pass reads them; `from`/`to` are hh:mm:ss. */
export function partNotes(i: number, from: string, to: string, notes: string): string {
  return `### Phần ${i} (${from}–${to})\n${notes}`;
}
/** Writing pass of a long meeting: the part notes instead of the transcript. Relies on PART_SYSTEM's VIỆC:/CHỐT:. */
export function combineMessage(parts: string[]): string {
  return (
    `Cuộc họp dài nên transcript được thay bằng ghi chép chi tiết của từng phần, theo thứ tự thời gian. ` +
    `Viết biên bản cho cả cuộc họp từ các ghi chép này.\n` +
    `Ghi chép đánh dấu việc được giao bằng "VIỆC:" và điều đã chốt bằng "CHỐT:". Mọi VIỆC phải có trong todos, giữ ` +
    `tên người nhận (owner) và mốc giờ (time); các VIỆC là bước của cùng một đầu việc thì gộp thành một phần tử theo ` +
    `luật todos. Mọi điều CHỐT phải có trong biên bản. ` +
    `Ai nói, trình bày, đề xuất gì thì ghi đúng người như ghi chép, không chuyển sang người khác.` +
    `\n\n<notes>\n${parts.join("\n\n")}\n</notes>`
  );
}
/** One topic the note left out, for TOPIC_SYSTEM: its name, then its slice of the transcript. */
export function topicMessage(name: string, transcript: string): string {
  return `Chủ đề: ${name}\n\n${transcript}`;
}
