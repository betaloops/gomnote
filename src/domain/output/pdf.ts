/**
 * A meeting as a PDF: the page (HTML) printed by electron/main/pdf.ts. Two halves that do not know each other:
 *   PdfDoc       what is in it (`pdfDoc`: the parts the user chose, the user's name instead of "Tôi")
 *   PdfTemplate  how it looks (paper, colour, logo, header and footer): plain data, so that users can have their own later
 * Written for someone who was not in the app: no model names, warnings or doubtful-word marks. Pure, no I/O.
 */
import { APP } from "../../core/app.js";
import { lang, t } from "../../core/i18n/index.js";
import type { MeetingSpeaker, Segment } from "../../core/types.js";
import { formatTime } from "./markdown.js";
import { marksHtml } from "./marks.js";

/** What the user chose to export. */
export interface PdfParts {
  summary: boolean;
  transcript: boolean;
  notes: boolean;
}

/** A line of the header or footer. `{title}`, `{date}`, `{page}` and `{pages}` are filled in; anything else is plain text. */
export interface PdfLine {
  left: string;
  center: string;
  right: string;
}

export interface PdfTemplate {
  paper: "A4" | "Letter";
  /** Millimetres. */
  margin: { top: number; bottom: number; side: number };
  /** Points. */
  fontSize: number;
  /** Headings and links, "#rrggbb". */
  accent: string;
  /** Above the title on the first page; `src` = data: URL (the page loads nothing from outside). */
  logo: { src: string; align: "left" | "center" | "right"; height: number } | null;
  header: PdfLine;
  footer: PdfLine;
}

/** The website, written like the name: readers of the file may not know the app. */
const SITE = APP.domain.replace(APP.id, APP.name);

export const defaultPdfTemplate = (): PdfTemplate => ({
  paper: "A4",
  margin: { top: 18, bottom: 20, side: 20 },
  fontSize: 10.5,
  accent: "#2f5fd0",
  logo: null,
  header: { left: "", center: "", right: "" },
  footer: { left: t("Created with {app}", { app: SITE }), center: "", right: "{page}/{pages}" },
});

/** Consecutive words of one speaker; "" = nobody known. */
interface PdfTurn {
  who: string;
  segments: { start: number; text: string }[];
}

export interface PdfDoc {
  title: string;
  /** Day and time, in the language of the app. */
  date: string;
  duration: string;
  participants: string[];
  summary: string | null;
  notes: string | null;
  transcript: PdfTurn[] | null;
}

export interface PdfSource {
  title: string;
  createdAt: string;
  durationSec: number;
  summary: string | null;
  myNotes: string;
  segments: Pick<Segment, "track" | "speaker" | "start" | "text">[];
  speakers: Pick<MeetingSpeaker, "id" | "label" | "name">[];
}

/** `myName`: the name in the profile; "" = none, "Tôi" stays. A part the meeting does not have is left out. */
export function pdfDoc(m: PdfSource, parts: PdfParts, myName: string): PdfDoc {
  const me = myName.trim();
  const names = new Map(m.speakers.map((s) => [s.id, s.name ?? s.label]));
  const whoOf = (s: PdfSource["segments"][number]) =>
    (s.speaker && names.get(s.speaker)) || (s.track === "me" ? me || t("Me") : s.track === "them" ? t("Them") : "");
  const turns: PdfTurn[] = [];
  let last: string | undefined;
  for (const s of m.segments) {
    // Two unnamed voices may read the same: the turn follows the voice, not the name.
    const key = `${s.track}/${s.speaker ?? ""}`;
    if (key !== last) turns.push({ who: whoOf(s), segments: [] });
    last = key;
    turns.at(-1)!.segments.push({ start: s.start, text: s.text });
  }
  const when = new Date(m.createdAt);
  const locale = lang() === "vi" ? "vi-VN" : "en-GB";
  const spoke = me && m.segments.some((s) => s.track === "me" && !s.speaker) ? [me] : [];
  const named = m.speakers.flatMap((s) => (s.name ? [s.name] : []));
  return {
    title: m.title,
    date: `${when.toLocaleDateString(locale, { dateStyle: "long" })}, ${when.toLocaleTimeString(locale, { timeStyle: "short" })}`,
    duration: durationText(m.durationSec),
    participants: [...new Set([...spoke, ...named])],
    summary: parts.summary && m.summary?.trim() ? nameMe(m.summary, me) : null,
    notes: (parts.notes && m.myNotes.trim()) || null,
    transcript: parts.transcript && turns.length ? turns : null,
  };
}

/** "25 min", "2 hr 35 min", as the app shows it (renderer/app/ui.ts minutes). */
function durationText(sec: number): string {
  const min = Math.max(1, Math.round(sec / 60));
  const h = Math.floor(min / 60);
  return [h ? t("{n} hr", { n: h }) : "", min % 60 ? t("{n} min", { n: min % 60 }) : ""].filter(Boolean).join(" ");
}

export const pdfEmpty = (d: PdfDoc): boolean => !d.summary && !d.notes && !d.transcript;

/** The owner of an action item, "(Lan, Nam)" at its start; the name may hold brackets of its own ("(Team kỹ thuật (PM))"). */
const OWNER = /^\(((?:[^()]|\([^()]*\))+)\)/;

const TODO = /^(\s*[-*•]\s+\[[ xX]\]\s+)(.*)$/;

/**
 * "Tôi" ("Me" in English notes) as the owner of an action item → the user's name: the reader is someone else. Only the owner ("(Tôi, Lan) …", or
 * "Tôi …" in notes from before the brackets), never "tôi" inside a sentence.
 */
function nameMe(summary: string, me: string): string {
  if (!me) return summary;
  const item = (whole: string) => {
    // Marks before the brackets: the name, or the whole item, is bold.
    const marks = /^\*{1,3}(?=\()/.exec(whole)?.[0] ?? "";
    const s = whole.slice(marks.length);
    const brackets = OWNER.exec(s);
    if (!brackets) return s.replace(/^(\*\*)?Tôi(?=(?:\*\*)?(?:[\s:,–-]|$))/u, (_m, bold = "") => `${bold}${me}`);
    const owners = brackets[1]!.split(",").map((o) => (/^(?:tôi|me)$/iu.test(o.trim()) ? me : o.trim()));
    return `${marks}(${owners.join(", ")})${s.slice(brackets[0].length)}`;
  };
  return summary
    .split("\n")
    .map((l) => l.replace(TODO, (_m, mark: string, rest: string) => mark + item(rest)))
    .join("\n");
}

// ───────────────────────── page ─────────────────────────

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ENTITIES[c]!);

const TS = /\s*\[(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\]/g;

/** Fonts with every Vietnamese letter. Not the system UI font: macOS does not let it be embedded, viewers then show another. */
const FONT = `"Helvetica Neue", "Segoe UI", Arial, sans-serif`;

/** A long turn gets a time again after this many seconds. */
const STAMP_EVERY = 60;

/** Timestamps link to the transcript when it is in the file (`at` = its segment), and are left out when it is not. */
function inline(s: string, at: ((sec: number) => number) | null): string {
  const words = esc(at ? s : s.replace(TS, "")).replace(/`([^`]+)`/g, "<code>$1</code>");
  return marksHtml(words).replace(TS, (_m, h: string | undefined, m: string, sec: string) => {
    const n = Number(h ?? 0) * 3600 + Number(m) * 60 + Number(sec);
    return ` <a class="ts" href="#s${at?.(n)}">${formatTime(n)}</a>`;
  });
}

function summaryHtml(md: string, at: ((sec: number) => number) | null): string {
  const out: string[] = [];
  let list = false;
  const close = () => {
    if (list) out.push("</ul>");
    list = false;
  };
  for (const line of md.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    const item = /^(\s*)[-*•]\s+(.*)$/.exec(line);
    if (item) {
      if (!list) out.push("<ul>");
      list = true;
      const sub = item[1]!.length >= 2 ? " sub" : "";
      const todo = /^\[([ xX])\]\s+(.*)$/.exec(item[2]!);
      if (todo) {
        const done = todo[1] !== " ";
        const owner = OWNER.exec(todo[2]!)?.[0] ?? "";
        const box = `<svg class="box" viewBox="0 0 12 12"><rect x=".75" y=".75" width="10.5" height="10.5" rx="2"/>${done ? '<path d="M3 6.2 5.2 8.4 9 3.9"/>' : ""}</svg>`;
        const text = `${owner ? `<b>${esc(owner)}</b>` : ""}${inline(todo[2]!.slice(owner.length), at)}`;
        out.push(`<li class="todo${done ? " done" : ""}${sub}">${box}${text}</li>`);
      } else out.push(`<li class="${sub.trim()}">${inline(item[2]!, at)}</li>`);
      continue;
    }
    close();
    if (heading) {
      const level = Math.min(3, Math.max(2, heading[1]!.length));
      out.push(`<h${level}>${inline(heading[2]!, at)}</h${level}>`);
    } else out.push(`<p>${inline(line.replace(/^>\s*/, ""), at)}</p>`);
  }
  close();
  return out.join("\n");
}

/** A line of "My notes": as typed, "- …" as a bullet (the window draws the same, renderer/app/bullets.ts). */
function noteLine(l: string): string {
  const [mark = "", before = ""] = /^(\s*)[-*•]\s+/.exec(l) ?? [];
  const depth = Math.min(4, Math.floor(before.replace(/\t/g, "  ").length / 2));
  return mark ? `<div class="b d${depth}">${marksHtml(esc(l.slice(mark.length)))}</div>` : `<div>${marksHtml(esc(l)) || "<br>"}</div>`;
}

function transcriptHtml(turns: PdfTurn[]): string {
  let i = 0;
  const time = (sec: number) => `<span class="time">${formatTime(sec)}</span>`;
  return turns
    .map((turn) => {
      let stamped = turn.segments[0]!.start;
      let text = "";
      for (const s of turn.segments) {
        if (s.start - stamped >= STAMP_EVERY) {
          text += `</p>\n<p>${time(s.start)} `;
          stamped = s.start;
        }
        text += `<span id="s${i++}">${esc(s.text)}</span> `;
      }
      const who = turn.who ? `<b>${esc(turn.who)}</b> ` : "";
      return `<div class="who">${who}${time(turn.segments[0]!.start)}</div>\n<p>${text}</p>`;
    })
    .join("\n");
}

/** The whole page. No script, nothing loaded from outside (CSP). */
export function pdfHtml(d: PdfDoc, tpl: PdfTemplate): string {
  const starts = d.transcript?.flatMap((x) => x.segments.map((s) => s.start)) ?? [];
  /** The last segment that has started at `sec`. */
  const at = starts.length
    ? (sec: number) =>
        Math.max(
          0,
          starts.findLastIndex((x) => Math.floor(x) <= sec),
        )
    : null;
  const meta = [d.date, d.duration].map(esc).join(" · ");
  const parts = [
    d.summary ? summaryHtml(d.summary, at) : "",
    d.notes ? `<h2>${esc(t("My notes"))}</h2>\n<div class="notes">${d.notes.split("\n").map(noteLine).join("\n")}</div>` : "",
    d.transcript
      ? `<h2${d.summary || d.notes ? ' class="new-page"' : ""}>${esc(t("Transcript"))}</h2>\n${transcriptHtml(d.transcript)}`
      : "",
  ];
  return `<!doctype html>
<html lang="${lang()}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>${esc(d.title)}</title>
<style>${css(tpl)}</style>
</head>
<body>
${tpl.logo ? `<div class="logo"><img src="${esc(tpl.logo.src)}" alt=""></div>` : ""}
<h1>${esc(d.title)}</h1>
<div class="meta">${meta}</div>
${d.participants.length ? `<div class="meta">${esc(t("Participants: {names}", { names: d.participants.join(", ") }))}</div>` : ""}
${parts.filter(Boolean).join("\n")}
</body>
</html>
`;
}

function css(tpl: PdfTemplate): string {
  return `
body { margin: 0; font: ${tpl.fontSize}pt/1.5 ${FONT}; color: #1d1d1f; overflow-wrap: break-word; }
.logo { margin-bottom: 5mm; text-align: ${tpl.logo?.align ?? "left"}; }
.logo img { height: ${tpl.logo?.height ?? 0}mm; }
h1 { margin: 0 0 6pt; font-size: 1.75em; line-height: 1.25; }
h2 { margin: 18pt 0 6pt; font-size: 1.2em; line-height: 1.3; color: ${tpl.accent}; }
h3 { margin: 12pt 0 4pt; font-size: 1.05em; }
h1, h2, h3 { text-transform: uppercase; }
h1, h2, h3, .who { break-after: avoid; }
p { margin: 0 0 5pt; orphans: 2; widows: 2; }
.meta { font-size: 0.92em; color: #6b6b70; }
ul { margin: 0 0 6pt; padding: 0 0 0 14pt; }
li { margin: 0 0 4pt; break-inside: avoid; }
li.sub { margin-left: 14pt; }
li.todo { list-style: none; position: relative; }
.box { position: absolute; left: -14pt; top: 0.28em; width: 9pt; height: 9pt; fill: none; stroke: #8a8a90; stroke-width: 1.2; }
.done { color: #6b6b70; }
.done .box { stroke: ${tpl.accent}; }
code { font-family: Menlo, Consolas, monospace; font-size: 0.92em; }
a { color: ${tpl.accent}; text-decoration: none; }
.ts, .time { font-size: 0.85em; font-variant-numeric: tabular-nums; }
.time { color: #8a8a90; }
.notes > div { white-space: pre-wrap; }
.b { position: relative; padding-left: 12pt; }
.b::before { content: "•"; position: absolute; left: 2pt; }
.d1 { margin-left: 12pt; }
.d2 { margin-left: 24pt; }
.d3 { margin-left: 36pt; }
.d4 { margin-left: 48pt; }
.who { margin-top: 9pt; }
.new-page { break-before: page; margin-top: 0; }
`;
}

/** Header or footer for Chromium's printToPDF: a page of its own, so every style is inline. Empty = nothing printed. */
export function pdfLine(line: PdfLine, d: Pick<PdfDoc, "title" | "date">, tpl: PdfTemplate): string {
  const fill = (s: string) =>
    esc(s).replace(/\{(title|date|page|pages)\}/g, (_m, k: string) =>
      k === "page"
        ? '<span class="pageNumber"></span>'
        : k === "pages"
          ? '<span class="totalPages"></span>'
          : esc(k === "title" ? d.title : d.date),
    );
  if (!line.left && !line.center && !line.right) return "<span></span>";
  const cell = (s: string, align: string) => `<span style="flex:1;text-align:${align}">${fill(s)}</span>`;
  const style = `display:flex;width:100%;gap:4mm;padding:0 ${tpl.margin.side}mm;font:7.5pt ${FONT.replaceAll('"', "'")};color:#8a8a90;-webkit-print-color-adjust:exact`;
  return `<div style="${style}">${cell(line.left, "left")}${cell(line.center, "center")}${cell(line.right, "right")}</div>`;
}
