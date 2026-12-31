/** A meeting as a PDF page (src/domain/output/pdf.ts): what goes in, "Tôi" → the user's name, timestamps, escaping. */
import { afterEach, describe, expect, it } from "vitest";
import { setLang } from "../../src/core/i18n/index.js";
import { defaultPdfTemplate, pdfDoc, pdfEmpty, pdfHtml, pdfLine, type PdfSource } from "../../src/domain/output/pdf.js";

const ALL = { summary: true, transcript: true, notes: true };

const meeting = (patch: Partial<PdfSource> = {}): PdfSource => ({
  title: "Tiến độ <dự án>",
  createdAt: "2026-12-07T03:00:00.000Z",
  durationSec: 1500,
  summary: [
    "## Việc cần làm",
    "- [ ] (Tôi, Lan) Gửi báo giá cho Tôi & Nam [00:00:12]",
    "- [x] Tôi gửi plan [00:01:30]",
    "- [ ] Tôiet kiểm tra",
    "- [ ] (Team kỹ thuật (PM)) Tích hợp",
    "",
    "## Tiến độ",
    "- Tôi thấy ổn [00:01:30], **chốt** thứ 6",
    "  - ý phụ",
  ].join("\n"),
  myNotes: "dòng 1\n<b>dòng 2</b> [00:00:12]",
  segments: [
    { track: "me", start: 0, text: "Chào mọi người." },
    { track: "them", speaker: "S1", start: 10.4, text: "Chào anh." },
    { track: "them", speaker: "S1", start: 12, text: "Bắt đầu nhé <script>." },
    { track: "them", speaker: "S1", start: 90, text: "Sang phần hai." },
    { track: "them", speaker: "S2", start: 100, text: "OK." },
    { track: "them", start: 110, text: "Ừ." },
  ],
  speakers: [
    { id: "S1", label: "Người mới 1", name: "Lan" },
    { id: "S2", label: "Người mới 2", name: null },
  ],
  ...patch,
});

const page = (parts = ALL, me = "Vũ", m = meeting()) => pdfHtml(pdfDoc(m, parts, me), defaultPdfTemplate());

afterEach(() => setLang("en"));

describe("pdfDoc", () => {
  it("only has the parts chosen, and says when none is left", () => {
    const d = pdfDoc(meeting(), { summary: true, transcript: false, notes: false }, "");
    expect(d.summary).not.toBeNull();
    expect([d.transcript, d.notes]).toEqual([null, null]);
    expect(pdfEmpty(d)).toBe(false);
    expect(pdfEmpty(pdfDoc(meeting({ summary: null }), { summary: true, transcript: false, notes: false }, ""))).toBe(true);
    expect(pdfEmpty(pdfDoc(meeting({ myNotes: " \n" }), { summary: false, transcript: false, notes: true }, ""))).toBe(true);
  });

  it("names the user as owner of an action item, never inside a sentence", () => {
    const s = pdfDoc(meeting(), ALL, "Vũ").summary!;
    expect(s).toContain("- [ ] (Vũ, Lan) Gửi báo giá cho Tôi & Nam");
    expect(s).toContain("- [x] Vũ gửi plan");
    expect(s).toContain("- [ ] Tôiet kiểm tra");
    expect(s).toContain("- Tôi thấy ổn");
    expect(pdfDoc(meeting(), ALL, " ").summary).toBe(meeting().summary);
  });

  it("a name with $ in it is put in as it is", () => {
    expect(pdfDoc(meeting(), ALL, "A$&B").summary).toContain("- [x] A$&B gửi plan");
  });

  it("lists only people with a name, once each; the user first, if they spoke", () => {
    expect(pdfDoc(meeting(), ALL, "Vũ").participants).toEqual(["Vũ", "Lan"]);
    expect(pdfDoc(meeting(), ALL, "Lan").participants).toEqual(["Lan"]);
    expect(pdfDoc(meeting(), ALL, "").participants).toEqual(["Lan"]);
    // Several people on the user's mic: the user is there only by name.
    const room = meeting({ segments: [{ track: "me", speaker: "S1", start: 0, text: "A" }] });
    expect(pdfDoc(room, ALL, "Vũ").participants).toEqual(["Lan"]);
    const imported = meeting({ segments: [{ track: "mixed", start: 0, text: "A" }], speakers: [] });
    expect(pdfDoc(imported, ALL, "Vũ").participants).toEqual([]);
  });

  it("groups the transcript by voice, in the language of the app for people without one", () => {
    const who = (me: string) => pdfDoc(meeting(), ALL, me).transcript!.map((x) => [x.who, x.segments.length]);
    expect(who("Vũ")).toEqual([
      ["Vũ", 1],
      ["Lan", 3],
      ["Người mới 2", 1],
      ["Them", 1],
    ]);
    setLang("vi");
    expect(who("")[0]).toEqual(["Tôi", 1]);
    expect(pdfDoc(meeting(), ALL, "")).toMatchObject({
      duration: "25 phút",
      date: expect.stringMatching(/^\d+ tháng 12, 2026, \d\d:\d\d$/),
    });
    const long = (durationSec: number) => pdfDoc(meeting({ durationSec }), ALL, "").duration;
    expect([20, 7200, 9300].map(long)).toEqual(["1 phút", "2 giờ", "2 giờ 35 phút"]);
  });
});

describe("pdfHtml", () => {
  it("links timestamps to the segment being said then; every link has its target", () => {
    const h = page();
    expect(h).toContain('<a class="ts" href="#s2">00:00:12</a>');
    expect(h).toContain('<a class="ts" href="#s3">00:01:30</a>');
    for (const m of h.matchAll(/href="#([^"]+)"/g)) expect(h).toContain(`id="${m[1]}"`);
  });

  it("without the transcript, timestamps are left out of the summary; the user's notes stay as typed", () => {
    const h = page({ summary: true, transcript: false, notes: true });
    expect(h).not.toContain("<a ");
    expect(h).toContain("Tôi thấy ổn, <strong>chốt</strong> thứ 6");
    expect(h).toContain("<div>dòng 1</div>\n<div>&lt;b&gt;dòng 2&lt;/b&gt; [00:00:12]</div>");
  });

  it("escapes everything that came from the meeting", () => {
    const h = page();
    expect(h).not.toMatch(/<script|<dự án>/);
    expect(h).toContain("<h1>Tiến độ &lt;dự án&gt;</h1>");
    expect(h).toContain("nhé &lt;script&gt;.");
  });

  it("shows ticks, owners, sub-items, and a new time in a long turn", () => {
    const h = page();
    expect(h.match(/<li class="todo/g)).toHaveLength(4);
    expect(h.match(/<li class="todo done"/g)).toHaveLength(1);
    expect(h).toContain("<b>(Vũ, Lan)</b> Gửi báo giá");
    expect(h).toContain("<b>(Team kỹ thuật (PM))</b> Tích hợp");
    expect(h).toContain('<li class="sub">ý phụ</li>');
    expect(h).toContain('<p><span class="time">00:01:30</span> <span id="s3">');
  });

  it("the transcript starts a page only when something is before it", () => {
    expect(page()).toContain('<h2 class="new-page">Transcript</h2>');
    expect(page({ summary: false, transcript: true, notes: false })).toContain("<h2>Transcript</h2>");
  });

  it("the look comes from the template: logo, colour", () => {
    const tpl = {
      ...defaultPdfTemplate(),
      accent: "#aa0000",
      logo: { src: "data:image/png;base64,AA", align: "right" as const, height: 12 },
    };
    const h = pdfHtml(pdfDoc(meeting(), ALL, ""), tpl);
    expect(h).toContain('<div class="logo"><img src="data:image/png;base64,AA" alt=""></div>');
    expect(h).toContain("color: #aa0000");
    expect(page()).not.toContain('class="logo"><img');
  });
});

describe("bold and italic", () => {
  it("are printed in the summary and My notes; a bold owner is still the user", () => {
    const m = meeting({ summary: "## Việc cần làm\n- [ ] **(Tôi) Gửi *plan***", myNotes: "Gọi **khách**\n2*3*4 <b>" });
    const h = page({ summary: true, transcript: false, notes: true }, "Vũ", m);
    expect(h).toContain("<strong>(Vũ) Gửi <em>plan</em></strong>");
    expect(h).toContain("<div>Gọi <strong>khách</strong></div>\n<div>2*3*4 &lt;b&gt;</div>");
  });

  it("bullets of My notes are printed as bullets", () => {
    const h = page(
      { summary: false, transcript: false, notes: true },
      "",
      meeting({ myNotes: "Giá\n- **50** triệu\n  - chưa VAT\n\n-5 độ" }),
    );
    expect(h).toContain(
      '<div>Giá</div>\n<div class="b d0"><strong>50</strong> triệu</div>\n<div class="b d1">chưa VAT</div>\n<div><br></div>\n<div>-5 độ</div>',
    );
  });
});

describe("pdfLine", () => {
  const d = { title: "A <b> {page}", date: "7/12" };
  const tpl = defaultPdfTemplate();

  it("fills in the placeholders, escaped, and keeps other text", () => {
    const h = pdfLine({ left: "{title} – {date}", center: "{other} & co", right: "{page}/{pages}" }, d, tpl);
    expect(h).toContain("A &lt;b&gt; {page} – 7/12");
    expect(h).toContain("{other} &amp; co");
    expect(h).toContain('<span class="pageNumber"></span>/<span class="totalPages"></span>');
  });

  it("an empty line prints nothing (Chromium would print its own)", () => {
    expect(pdfLine(tpl.header, d, tpl)).toBe("<span></span>");
    expect(pdfLine(tpl.footer, d, tpl)).toContain("Created with Gomnote.app<");
  });
});
