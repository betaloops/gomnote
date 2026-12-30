/**
 * Built-in summary templates (docs/design/summary-templates.md). A template only shapes
 * the note's sections (which groups, in which order) and adds rules for one kind of meeting: the output schema, the
 * "Việc cần làm" rules and the markdown form stay the same for every template (summarize/note.ts).
 *
 * `name` and `hint` are English i18n keys (core/i18n/vi.json translates them): the app shows them. Group headings,
 * guides and rules are sent to the LLM and stay Vietnamese, like every prompt (prompts/summary.ts); an English window shows
 * them in English (`builtInShown`). Like the other
 * prompts: no person, company or topic named as an example (Qwen3-8B copied them into notes).
 */
import crypto from "node:crypto";
import type { MeetingLanguage } from "../../core/asr.js";
import type { SummaryTemplate, TemplateSection } from "../../core/data.js";
import { t as tr, type UiLang } from "../../core/i18n/index.js";

export const GENERAL_TEMPLATE = "general";

export const BUILT_IN_TEMPLATES: readonly SummaryTemplate[] = [
  {
    id: GENERAL_TEMPLATE,
    name: "General",
    hint: "Any meeting: groups by topic.",
    sections: [],
    rules: "",
  },
  {
    id: "daily",
    name: "Daily stand-up",
    hint: "Short daily meeting: each person says what they did, will do, and what blocks them.",
    sections: [
      {
        heading: "người báo cáo",
        guide:
          'người đó đã làm, sẽ làm, đang vướng gì; mỗi point mở đầu bằng "Đã làm:", "Sẽ làm:" hoặc "Vướng:"; chỉ ghi phần người đó có nói.',
        each: true,
      },
      { heading: "Vướng mắc cần xử lý", guide: "vướng mắc cần người khác gỡ hoặc cần quyết, ai gỡ, gỡ thế nào nếu đã bàn." },
    ],
    rules: `- Mỗi người lần lượt cập nhật. Việc một người tự kể là sẽ làm KHÔNG phải việc trong todos (ghi ở nhóm của người đó);
  todos chỉ gồm việc được giao thêm và việc gỡ vướng mắc có người nhận.
- Points rất ngắn, khoảng 15 từ.`,
    other: true,
  },
  {
    id: "weekly",
    name: "Weekly team meeting",
    hint: "Recurring team or operations meeting: each team or person reports, then shared decisions.",
    sections: [
      { heading: "Tình hình chung", guide: "kết quả và con số chính của cả nhóm, nếu có người tổng kết." },
      {
        heading: "team hoặc người báo cáo",
        guide: "con số chính, vấn đề, điều được chốt về phần đó.",
        each: true,
      },
      { heading: "Quyết định và ưu tiên", guide: "quyết định chung, ưu tiên cho kỳ tới." },
    ],
    rules: `- Các phần báo cáo lần lượt: gom theo team (dùng tên team nếu được gọi tên) hoặc theo người báo cáo.
- Báo cáo và kế hoạch mà team tự trình bày ghi ở nhóm của team đó, không vào todos.
- Con số chính giữ kèm so sánh khi người họp có so sánh (với kỳ trước, với mục tiêu).`,
    other: true,
  },
  {
    id: "one-on-one",
    name: "1:1",
    hint: "Two people, usually a manager and a team member: progress, problems, feedback, growth.",
    sections: [
      { heading: "Cập nhật công việc", guide: "tiến độ, kết quả chính được báo." },
      { heading: "Khó khăn và cần hỗ trợ", guide: "vướng mắc, điều cần người kia giúp hay quyết." },
      { heading: "Feedback", guide: "nhận xét hai chiều; ghi rõ ai nhận xét ai, đúng chiều ý (khen hay góp ý)." },
      { heading: "Phát triển và định hướng", guide: "mục tiêu, kỹ năng, nguyện vọng, lộ trình." },
    ],
    rules: `- Cuộc họp riêng giữa hai người. Ghi trung tính, đúng lời người nói; không tự đánh giá, không đoán cảm xúc hay động cơ.
- Chuyện riêng ngoài công việc (sức khoẻ, gia đình) chỉ ghi khi ảnh hưởng tới công việc, và ghi chung chung.`,
    other: true,
  },
  {
    id: "review",
    name: "Review / feedback",
    hint: "Reviewing work (a video, a design, a page, a plan): what to keep, change or drop.",
    sections: [
      {
        heading: "hạng mục được review",
        guide:
          'một hạng mục là một sản phẩm, một phiên bản hay một phần của sản phẩm; mỗi point mở đầu bằng "Giữ:", "Sửa:" hoặc "Bỏ:", ghi đúng chiều góp ý.',
        each: true,
      },
      { heading: "Định hướng chung", guide: "nhận xét áp cho mọi hạng mục, tiêu chí để duyệt." },
    ],
    rules: `- Các chi tiết sửa của cùng một hạng mục: một việc trong todos cho người làm hạng mục đó (luật GỘP), chi tiết ở nhóm của hạng mục.
- Hạn nộp bản sửa chỉ ghi khi được nói.`,
    other: true,
  },
  {
    id: "brainstorm",
    name: "Brainstorm",
    hint: "Looking for ideas: which ideas came up and which were picked.",
    sections: [
      { heading: "Mục tiêu", guide: "vấn đề hay mục tiêu cần ý tưởng, ràng buộc (ngân sách, thời gian)." },
      { heading: "Các ý tưởng", guide: "các ý được đưa ra, gộp ý giống nhau, ai đề xuất nếu rõ; nhóm này được tới 10 points." },
      { heading: "Ý được chọn", guide: "ý được chọn hay ưu tiên và lý do; ý bị loại và lý do nếu có nói." },
    ],
    rules: `- Ghi ý tưởng gọn, đúng ý người nói, không phát triển thêm.
- Ý chỉ được nêu mà chưa ai chốt thì không ghi là đã chọn.`,
    other: true,
  },
  {
    id: "client",
    name: "Client meeting",
    hint: "With a client or partner: what they ask for, how they react, what both sides agreed.",
    sections: [
      { heading: "Bối cảnh và mục tiêu", guide: "bên kia là ai nếu rõ, mục đích buổi họp." },
      { heading: "Yêu cầu của khách", guide: "yêu cầu, brief, kỳ vọng, con số bên khách đưa ra." },
      { heading: "Phản hồi của khách", guide: "bên khách đồng ý, phản đối, lo ngại điều gì." },
      { heading: "Thống nhất hai bên", guide: "điều hai bên đã thống nhất: phạm vi, giá, lịch; điểm chưa thống nhất ghi rõ là chưa chốt." },
    ],
    rules: `- Phân biệt rõ bên mình và bên khách khi transcript cho thấy ai thuộc bên nào ("Tôi" là bên mình).
- Việc bên khách nhận làm vẫn vào todos, owner là tên người hoặc tên công ty bên khách.`,
    other: true,
  },
  {
    id: "interview-hiring",
    name: "Job interview",
    hint: "Interviewing a candidate: their background and answers, without judging them.",
    sections: [
      { heading: "Thông tin ứng viên", guide: "vị trí ứng tuyển, kinh nghiệm, kỹ năng ứng viên tự nêu." },
      {
        heading: "câu hỏi hay chủ đề được hỏi",
        guide: "câu trả lời chính của ứng viên, ví dụ và con số cụ thể ứng viên đưa ra.",
        each: true,
      },
      { heading: "Câu hỏi của ứng viên", guide: "điều ứng viên hỏi lại và câu trả lời." },
      { heading: "Thoả thuận và bước tiếp theo", guide: "mức lương mong muốn, thời gian bắt đầu, vòng tiếp theo, nếu được nói." },
    ],
    rules: `- Chỉ ghi điều được nói. KHÔNG đánh giá, chấm điểm hay kết luận về ứng viên (giỏi, phù hợp, yếu…); nhận xét do người
  phỏng vấn nói ra trong buổi thì ghi rõ là nhận xét của ai.
- Không ghi chi tiết đời tư (tuổi, gia đình, sức khoẻ, tôn giáo).`,
    other: false,
  },
  {
    id: "interview-user",
    name: "User interview",
    hint: "Talking with a user or customer to learn their needs, habits and problems.",
    sections: [
      { heading: "Người được phỏng vấn", guide: "vai trò, bối cảnh công việc hay sử dụng mà họ tự nêu." },
      { heading: "Nhu cầu và vấn đề", guide: "việc họ cần làm, khó khăn, cách họ đang xoay xở." },
      { heading: "Hành vi và trải nghiệm", guide: "họ đang dùng gì, dùng thế nào, chỗ thích và không thích." },
      { heading: "Mong muốn và đề xuất", guide: "thay đổi hay tính năng họ muốn, họ nói vì sao." },
      { heading: "Câu nói đáng chú ý", guide: "1–3 câu tiêu biểu, trích gần nguyên văn trong ngoặc kép." },
    ],
    rules: `- Tách rõ điều người được phỏng vấn tự nói với điều người phỏng vấn gợi ý.
- Không suy ra insight hay kết luận chung ngoài lời họ nói.`,
    other: true,
  },
];

/** Group headings of the built-in templates in notes written in English. */
export const HEADINGS_EN: Readonly<Record<string, string>> = {
  "Vướng mắc cần xử lý": "Blockers to resolve",
  "Tình hình chung": "Overview",
  "Quyết định và ưu tiên": "Decisions and priorities",
  "Cập nhật công việc": "Work updates",
  "Khó khăn và cần hỗ trợ": "Problems and support needed",
  "Phát triển và định hướng": "Growth and direction",
  "Định hướng chung": "Overall direction",
  "Mục tiêu": "Goal",
  "Các ý tưởng": "Ideas",
  "Ý được chọn": "Ideas picked",
  "Bối cảnh và mục tiêu": "Background and goals",
  "Yêu cầu của khách": "Client requests",
  "Phản hồi của khách": "Client feedback",
  "Thống nhất hai bên": "Agreed by both sides",
  "Thông tin ứng viên": "Candidate background",
  "Câu hỏi của ứng viên": "Candidate's questions",
  "Thoả thuận và bước tiếp theo": "Terms and next steps",
  "Người được phỏng vấn": "Interviewee",
  "Nhu cầu và vấn đề": "Needs and problems",
  "Hành vi và trải nghiệm": "Behavior and experience",
  "Mong muốn và đề xuất": "Wishes and suggestions",
  "Câu nói đáng chú ý": "Notable quotes",
};

/**
 * The built-in templates as an English window shows them, to read and to edit: for each group, in order, its guide and, for a
 * repeating one, what it repeats for (fixed headings: HEADINGS_EN). The LLM gets the Vietnamese ones above until the user
 * saves an edit: then the text they saw is theirs.
 */
const SHOWN_IN_ENGLISH: Readonly<Record<string, { sections: readonly { guide: string; each?: string }[]; rules: string }>> = {
  daily: {
    sections: [
      {
        each: "person reporting",
        guide:
          'what that person did, will do and is stuck on; each point starts with "Done:", "Next:" or "Blocked:"; write only the parts they talked about.',
      },
      { guide: "blockers that need someone else's help or a decision, who helps, and how if it was discussed." },
    ],
    rules: `- People take turns giving updates. What someone says they will do is NOT an action item (write it in that person's section);
  action items are only extra work given in the meeting and blockers someone agreed to clear.
- Very short points, about 15 words.`,
  },
  weekly: {
    sections: [
      { guide: "the main results and numbers of the whole group, if someone summed them up." },
      { each: "team or person reporting", guide: "main numbers, problems, what was decided about that part." },
      { guide: "shared decisions, priorities for the next period." },
    ],
    rules: `- Reports come one after another: group them by team (use the team's name if it is said) or by the person reporting.
- Reports and plans a team presents itself go in that team's section, not in the action items.
- Keep the comparison with a main number when one was made (with the last period, with the target).`,
  },
  "one-on-one": {
    sections: [
      { guide: "progress, the main results reported." },
      { guide: "blockers, what the other person needs to help with or decide." },
      { guide: "feedback in both directions; say who gave it to whom and keep its meaning (praise or criticism)." },
      { guide: "goals, skills, wishes, career path." },
    ],
    rules: `- A private meeting between two people. Write neutrally, true to what was said; do not judge, do not guess feelings or motives.
- Private matters outside work (health, family) only when they affect the work, and in general terms.`,
  },
  review: {
    sections: [
      {
        each: "item reviewed",
        guide:
          'an item is a product, a version or a part of a product; each point starts with "Keep:", "Change:" or "Drop:", true to the feedback given.',
      },
      { guide: "comments that apply to every item, what it takes to be approved." },
    ],
    rules: `- All the changes to one item are one action item for the person working on it; the details go in the item's section.
- Write a deadline for the changes only when one was said.`,
  },
  brainstorm: {
    sections: [
      { guide: "the problem or goal that needs ideas, the limits (budget, time)." },
      { guide: "the ideas raised, similar ones merged, who suggested them if clear; this section may have up to 10 points." },
      { guide: "ideas picked or put first, and why; ideas turned down, and why if it was said." },
    ],
    rules: `- Write ideas briefly, as the person meant them, without developing them further.
- An idea that was only raised and not agreed on is not written as picked.`,
  },
  client: {
    sections: [
      { guide: "who the other side is if clear, the purpose of the meeting." },
      { guide: "requests, brief, expectations and numbers from the client." },
      { guide: "what the client agrees with, objects to or worries about." },
      { guide: "what both sides agreed: scope, price, schedule; say clearly which points are still open." },
    ],
    rules: `- Keep our side and the client's side apart when the transcript shows who is on which ("Me" is our side).
- Work the client takes on is an action item too, owned by the person or the company on the client's side.`,
  },
  "interview-hiring": {
    sections: [
      { guide: "the position, the experience and skills the candidate describes." },
      { each: "question or topic asked about", guide: "the candidate's main answer, with the examples and numbers they give." },
      { guide: "what the candidate asked, and the answers." },
      { guide: "expected salary, start date, next round, if they were mentioned." },
    ],
    rules: `- Write only what was said. Do NOT judge, score or conclude anything about the candidate (good, a fit, weak…); when the
  interviewer says such a thing in the meeting, say whose opinion it is.
- Leave out private details (age, family, health, religion).`,
  },
  "interview-user": {
    sections: [
      { guide: "their role, and the context of their work or use, as they describe it." },
      { guide: "what they need to do, what is hard, how they get by now." },
      { guide: "what they use now, how, what they like and dislike." },
      { guide: "changes or features they want, and the reasons they give." },
      { guide: "1–3 telling sentences, close to word for word, in quotation marks." },
    ],
    rules: `- Keep what the interviewee said apart from what the interviewer suggested.
- Do not draw insights or general conclusions beyond their words.`,
  },
};

/** A built-in as the window shows it in the UI language; its name and hint are translated apart (app/templates.ts). */
export function builtInShown(t: SummaryTemplate, ui: UiLang): SummaryTemplate {
  const en = ui === "en" ? SHOWN_IN_ENGLISH[t.id] : undefined;
  if (!en) return t;
  const sections = t.sections.map((s, i) => ({
    ...s,
    heading: en.sections[i]?.each ?? HEADINGS_EN[s.heading] ?? s.heading,
    guide: en.sections[i]?.guide ?? s.guide,
  }));
  return { ...t, sections, rules: en.rules };
}

/** The template for notes in `language`: a built-in's own headings change, a heading the user wrote never does. */
export function templateIn(t: SummaryTemplate, language: MeetingLanguage): SummaryTemplate {
  if (language === "vi" || !builtInTemplate(t.id)) return t;
  return { ...t, sections: t.sections.map((s) => (s.each ? s : { ...s, heading: HEADINGS_EN[s.heading] ?? s.heading })) };
}

/** A built-in template by id; null = no such built-in. */
export function builtInTemplate(id: string | undefined): SummaryTemplate | null {
  return BUILT_IN_TEMPLATES.find((t) => t.id === id) ?? null;
}

/**
 * The template a meeting uses: its own choice, else its folder's, else "general". An id that names no template (a user's
 * template deleted since) falls through to the next one. `own`: the user's templates (phase 3), before the built-ins.
 */
export function resolveTemplate(ids: (string | undefined)[], own: readonly SummaryTemplate[] = []): SummaryTemplate {
  for (const id of ids) {
    if (!id) continue;
    const t = own.find((x) => x.id === id) ?? builtInTemplate(id);
    if (t) return t;
  }
  return BUILT_IN_TEMPLATES[0]!;
}

// ── the user's own templates (heading, mô tả và luật) ──

/** Caps on what a user's template may hold: a template shapes the prompt, it is not a second prompt. */
export const TEMPLATE_LIMITS = { name: 60, hint: 200, sections: 10, heading: 80, guide: 400, rules: 2000, count: 50 } as const;

/** A built-in the user may edit (their version is saved under its id): every one but "general", the measured default. */
export function isEditableBuiltIn(id: string): boolean {
  return id !== GENERAL_TEMPLATE && !!builtInTemplate(id);
}

/** What templates.json may hold: the user's own templates and their edits of built-ins (one each). */
export function usableTemplates(list: SummaryTemplate[]): SummaryTemplate[] {
  const seen = new Set<string>();
  return list.filter((t) => (isOwnTemplateId(t.id) || isEditableBuiltIn(t.id)) && !seen.has(t.id) && seen.add(t.id));
}

export function isOwnTemplateId(id: unknown): id is string {
  return typeof id === "string" && /^t[0-9a-z]{6,24}$/.test(id);
}

/** A new id for a user's template (never a built-in's: those have no leading "t" + hex). */
export function newTemplateId(): string {
  return `t${crypto.randomBytes(5).toString("hex")}`;
}

/** One line of user text: no tags (the prompt wraps data in <…>), no control characters, single spaces. */
const line = (raw: unknown, max: number) =>
  String(raw ?? "")
    .replace(/[<>\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

/** Several lines of user text (rules): line breaks kept, at most one blank line in a row. */
const lines = (raw: unknown, max: number) =>
  String(raw ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[<>\u0000-\u0009\u000b-\u001f\u007f]/g, " ")
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, max);

/**
 * A user's template as typed in the app, checked and cleaned: a name, groups with a heading (quotes removed: the prompt
 * quotes it) and a guide, rules. Throws an Error with the message to show. `id`: kept when editing, new otherwise.
 */
export function normalizeTemplate(raw: unknown, id: string = newTemplateId()): SummaryTemplate {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const name = line(r.name, TEMPLATE_LIMITS.name);
  if (!name) throw new Error(tr("The template needs a name."));
  const rawSections = Array.isArray(r.sections) ? r.sections : [];
  if (rawSections.length > TEMPLATE_LIMITS.sections)
    throw new Error(tr("A template has at most {n} sections.", { n: TEMPLATE_LIMITS.sections }));
  const sections: TemplateSection[] = [];
  for (const s of rawSections) {
    const o = (s && typeof s === "object" ? s : {}) as Record<string, unknown>;
    const heading = line(o.heading, TEMPLATE_LIMITS.heading).replace(/["“”]/g, "").trim();
    const guide = line(o.guide, TEMPLATE_LIMITS.guide);
    if (!heading && !guide) continue; // an empty row left in the editor
    if (!heading) throw new Error(tr("Every section needs a title."));
    sections.push({ heading, guide: guide || tr("what the meeting said about this."), ...(o.each === true ? { each: true } : {}) });
  }
  if (sections.filter((s) => s.each).length > 1) throw new Error(tr("Only one section can repeat (one per person, item…)."));
  const lower = sections.filter((s) => !s.each).map((s) => s.heading.toLocaleLowerCase("vi"));
  if (new Set(lower).size !== lower.length) throw new Error(tr("Two sections have the same title."));
  return {
    id,
    name,
    hint: line(r.hint, TEMPLATE_LIMITS.hint),
    sections,
    rules: lines(r.rules, TEMPLATE_LIMITS.rules),
    ...(sections.length ? { other: r.other !== false } : {}),
  };
}
