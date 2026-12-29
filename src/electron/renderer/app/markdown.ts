/**
 * Mini markdown for the summary (and its action items: owners, ticks). Built as strings, not with `html`:
 * `inline` escapes the text first and then turns markdown marks into tags with regexes. `markdown` hands
 * the result over as trusted markup; every piece of summary text in it went through `inline` (or `esc`).
 */
import { S } from "./state.js";
import { esc, trusted, type Html } from "./html.js";
import { marksHtml, plain, toRuns } from "./marks.js";
import { richHtml } from "./rich.js";
import { isNoTodos, todoHeading } from "./todo-heading.js";
import { ICON, clock, tr } from "./ui.js";

// ───────────────────────── mini markdown (summary) ─────────────────────────

export const TS_RE = /\[(\d{1,2}:)?(\d{1,2}):(\d{2})\]/g;

export function inline(s: string): string {
  let h = esc(s);
  h = h.replace(/`([^`]+)`/g, "<code>$1</code>");
  h = marksHtml(h);
  // [hh:mm:ss] or [mm:ss] → jump into the transcript
  h = h.replace(TS_RE, (_m, hh: string | undefined, mm: string, ss: string) => {
    const sec = (hh ? parseInt(hh, 10) * 3600 : 0) + parseInt(mm, 10) * 60 + parseInt(ss, 10);
    return `<button class="ts" data-action="jump" data-t="${sec}">${clock(sec)}</button>`;
  });
  return h;
}

export interface TodoOwner {
  /** Filter key: lower-cased name; the user is one person whether written "Tôi" or by name. */
  key: string;
  label: string;
  /** Written as "Tôi" (or the user's name). */
  me: boolean;
  /** Where "Tôi" sits in the item text, to show the user's name instead; null otherwise. */
  toi: { at: number; len: number } | null;
}

const UNKNOWN_OWNER = /^(?:kh[oô]ng r[oõ]|ch[uư]a r[oõ]|unknown|n\/a)$/iu;

/** "Tôi", or "Me" in notes written in English. */
const isToi = (name: string) => /^(?:tôi|me)$/iu.test(name);

/** The user, written "Tôi" or by the name from the profile. */
const isMe = (name: string, myName: string) => isToi(name) || (!!myName && name.toLocaleLowerCase("vi") === myName.toLocaleLowerCase("vi"));

/** Where "Tôi" sits in the item text, so the user's own name can be shown instead; null when there is no name to show. */
const toiAt = (name: string, myName: string, at: number) => (isToi(name) && myName ? { at, len: name.length } : null);

/**
 * Owner of "(<Tên>) <việc>", as renderNote writes it (domain/summarize/note.ts): the name in brackets at the
 * start. Several owners ("(Lan, Nam) …") count as the first one, so the filter lists one chip per person.
 *
 * Notes written before the brackets — and the lines restored from part notes, where the name sits in the text —
 * fall back to "<Tên> <việc>": a known name (this meeting's speakers, saved voices, "Tôi", the user's
 * name) at the start, optionally bold or after "Anh/Chị/…", followed by a space or ":".
 * Otherwise a leading run of capitalized words that the note also writes capitalized mid-sentence
 * (`midNames`): "Nam cho team…" is Nam's when "…nói với Nam" is in the note, while "Kiểm tra…"
 * stays without an owner ("kiểm tra" is lower-case mid-sentence). A trailing "(?)" is dropped.
 */
export function todoOwner(text: string, people: string[], midNames: Set<string> = new Set()): TodoOwner | null {
  const myName = S.st?.profileName.trim() ?? "";
  const names = [...new Set(["Tôi", ...(myName ? [myName] : []), ...people].filter(Boolean))].sort((a, b) => b.length - a.length);
  // The name may hold one bracket of its own ("(Team kỹ thuật (PM)) …"); the lazy match stops at its own closing one.
  // The name, or the whole item, may be bold.
  const lead = /^\*{1,3}(?=\()/.exec(text)?.[0].length ?? 0;
  const brackets = /^\(\s*((?:[^()]|\([^()]*\))+?)\s*\)(?=$|[\s:,*–-])/u.exec(text.slice(lead));
  if (brackets) {
    const first = brackets[1]!.split(",")[0]!.trim().replace(/\s+/g, " ");
    // "(?)" or "(không rõ)" names nobody, and a whole phrase in brackets is not a name (old notes).
    if (first && first.split(" ").length <= 5 && !/^\?+$/.test(first) && !UNKNOWN_OWNER.test(first)) {
      const me = isMe(first, myName);
      const at = lead + brackets[0]!.indexOf(first);
      return { key: me ? "@me" : first.toLocaleLowerCase("vi"), label: me ? myName || tr("Me") : first, me, toi: toiAt(first, myName, at) };
    }
  }
  const m = /^(\*\*)?((?:anh|chị|em|bạn|cô|chú|bác|sếp)\s+)?/iu.exec(text)!;
  const rest = text.slice(m[0].length);
  for (const n of names) {
    if (rest.slice(0, n.length).toLocaleLowerCase("vi") !== n.toLocaleLowerCase("vi")) continue;
    const after = rest.slice(n.length);
    if (after && !/^(\*\*)?[\s:,–-]/u.test(after)) continue;
    // "Anh Tôi" is not the user; an honorific before "Tôi" means something else.
    const me = n === "Tôi" ? !m[2] : !!myName && n.toLocaleLowerCase("vi") === myName.toLocaleLowerCase("vi");
    if (n === "Tôi" && !me) continue;
    const label = me ? myName || tr("Me") : n;
    const toi = n === "Tôi" && myName ? { at: m[0].length, len: n.length } : null;
    return { key: me ? "@me" : n.toLocaleLowerCase("vi"), label, me, toi };
  }
  const words = /^(\p{Lu}\p{Ll}*(?:\s+\p{Lu}\p{Ll}*){0,2})/u.exec(rest)?.[1]?.split(/\s+/) ?? [];
  let k = 0;
  while (k < words.length && midNames.has(words[k]!)) k++;
  if (!k) return null;
  const name = words.slice(0, k).join(" ");
  const after = rest.slice(rest.indexOf(words[k - 1]!) + words[k - 1]!.length);
  if (after && !/^(\*\*)?(\s+\(\?\))?[\s:,–-]/u.test(after)) return null;
  const me = !!myName && name.toLocaleLowerCase("vi") === myName.toLocaleLowerCase("vi");
  return { key: me ? "@me" : name.toLocaleLowerCase("vi"), label: me ? myName : name, me, toi: null };
}

/** Capitalized words the note writes mid-sentence (after a lower-case word, a digit or a comma): names. */
function midSentenceNames(md: string): Set<string> {
  const out = new Set<string>();
  for (const m of md.matchAll(/[\p{Ll}\d,] +(\p{Lu}\p{Ll}+)/gu)) out.add(m[1]!);
  return out;
}

/** A list line of the summary: "- …" or "- [ ] …"; null = a heading, a table, text. */
export function summaryLine(raw: string): { todo: boolean; text: string } | null {
  const m = /^\s*[-*•]\s+(?:(\[[ xX]\])\s+)?(.*)$/.exec(raw);
  return m && { todo: !!m[1], text: m[2]! };
}

/** A list line under the one above it. */
export const isSub = (raw: string) => /^\s{2,}[-*•]\s/.test(raw);

/** `lines`: they can be edited (grip, click on the words); `edit`: the one being edited (line-edit.ts); `ask`: a card below a line (line-ask.ts). */
export function markdown(
  md: string,
  people: string[] = [],
  o: { lines?: boolean; edit?: typeof S.lineEdit; ask?: { line: number; card: Html } | null } = {},
): Html {
  const out: string[] = [];
  const lines = md.replace(/\r/g, "").split("\n");
  let list: "ul" | "ol" | null = null;
  let todoIndex = 0;
  const TODO_LINE = /^\s*[-*•]\s+\[([ xX])\]\s+(.*)$/;
  const mid = midSentenceNames(md);
  const allTodos = lines.flatMap((l) => {
    const t = TODO_LINE.exec(l);
    return t ? [{ done: t[1] !== " ", owner: todoOwner(t[2]!, people, mid) }] : [];
  });
  // Filter chips: everyone, each owner in order of first appearance, then items without one.
  const owners = new Map<string, string>();
  for (const t of allTodos) if (t.owner && !owners.has(t.owner.key)) owners.set(t.owner.key, t.owner.label);
  const noOwner = allTodos.some((t) => !t.owner);
  const who = S.todoWho && (owners.has(S.todoWho) || (S.todoWho === "?" && noOwner)) ? S.todoWho : "";
  const shown = (o: TodoOwner | null) => !who || (who === "?" ? !o : o?.key === who);
  const todoLines = allTodos.filter((t) => shown(t.owner));
  const todoDone = todoLines.filter((t) => t.done).length;
  // Filter: one small menu button on the heading line (the menu lists each owner with a count).
  const count = (k: string) => allTodos.filter((t) => (!k ? true : k === "?" ? !t.owner : t.owner?.key === k)).length;
  S.todoOwners = owners.size
    ? [["", tr("All")] as [string, string], ...owners, ...(noOwner ? [["?", tr("Unassigned")] as [string, string]] : [])].map(
        ([k, label]) => ({ key: k, label, n: count(k) }),
      )
    : [];
  const filterBtn = () => {
    if (!S.todoOwners.length) return "";
    const cur = S.todoOwners.find((o) => o.key === who)!;
    return `<button class="todo-who${who ? " on" : ""}" data-action="todoWhoMenu" aria-haspopup="menu" title="${tr("Filter action items by person")}">${esc(cur.label)}${ICON.caret}</button>`;
  };
  const edit = o.edit ?? null;
  // The line being edited may have moved (synced meanwhile). Gone: the editor goes to the end, so what is typed is not lost.
  const editAt = !edit || edit.kind === "todo" ? -1 : lines[edit.line] === edit.was ? edit.line : lines.indexOf(edit.was);
  const editor = () =>
    `<span class="what" id="lineEditor" contenteditable="true" data-rich role="textbox" aria-label="${tr("Edit line")}">${richHtml(edit!.text)}</span>`;
  const newLine = (todo: boolean, sub = "") =>
    `<li class="${todo ? "todo" : ""}${sub} editing">${todo ? `<span class="box" aria-hidden="true"></span>` : ""}${editor()}</li>`;
  const grip = (n: number) =>
    o.lines
      ? `<button class="grip" data-action="lineMenu" data-line="${n}" title="${tr("Drag to move, click for options")}" aria-label="${tr("Line options")}" aria-haspopup="menu">${ICON.grip}</button>`
      : "";
  /** Rows a line can be dropped at (line-drag.ts). */
  const at = (n: number) => (o.lines ? ` data-line="${n}"` : "");
  const what = (n: number, inner: string) =>
    n === editAt && edit!.kind === "text"
      ? editor()
      : `<span class="what"${o.lines ? ` data-action="lineEdit" data-line="${n}"` : ""}>${inner}</span>`;
  /** A heading is plain text: no bold or italic of its own. */
  const headingWords = (n: number, words: string) =>
    n === editAt && edit!.kind === "heading"
      ? `<span class="sec" id="lineEditor" contenteditable="plaintext-only" role="textbox" aria-label="${tr("Edit line")}">${esc(edit!.text)}</span>`
      : `<span class="sec"${o.lines ? ` data-action="lineEdit" data-line="${n}"` : ""}>${inline(words)}</span>`;
  const todosAt = todoHeading(lines);
  let editorShown = editAt >= 0;
  let inTodos = false;
  /** End of the action items: a new one is typed here. */
  const endTodos = () => {
    if (!inTodos) return;
    inTodos = false;
    if (edit?.kind === "todo") {
      if (list !== "ul") {
        closeList();
        out.push("<ul>");
        list = "ul";
      }
      out.push(newLine(true, edit.sub ? " sub" : ""));
      editorShown = true;
    }
    closeList();
    if (o.lines && !who && edit?.kind !== "todo")
      out.push(`<button class="line-add" data-action="lineTodo">${ICON.plus}<span>${tr("Add an action item")}</span></button>`);
  };
  const closeList = () => {
    if (list) out.push(`</${list}>`);
    list = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    let m: RegExpExecArray | null;
    if (/^\s*\|/.test(line)) {
      closeList();
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|/.test(lines[i]!)) {
        const cells = lines[i]!.trim()
          .replace(/^\||\|$/g, "")
          .split("|")
          .map((c) => c.trim());
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) rows.push(cells);
        i++;
      }
      i--;
      const [head, ...body] = rows;
      if (head) {
        out.push(`<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>`);
        for (const r of body) out.push(`<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`);
        out.push("</tbody></table>");
      }
    } else if ((m = /^(#{1,4})\s+(.*)$/.exec(line))) {
      endTodos();
      closeList();
      const level = Math.min(3, Math.max(2, m[1]!.length));
      // The action items heading carries the filter and the count: "VIỆC CẦN LÀM   [Tất cả ▾]  3/18".
      inTodos = i === todosAt;
      const isTodos = todoLines.length > 0 && inTodos;
      const progress = isTodos
        ? `${filterBtn()}<span class="todo-progress${todoDone === todoLines.length ? " full" : ""}" title="${tr(
            "{done}/{total} items done",
            {
              done: todoDone,
              total: todoLines.length,
            },
          )}">${todoDone}/${todoLines.length}</span>`
        : "";
      out.push(`<h${level}${progress ? ' class="has-progress"' : ""}>${headingWords(i, m[2]!)}${progress}</h${level}>`);
    } else if ((m = /^(\s*)[-*•]\s+(.*)$/.exec(line))) {
      if (list !== "ul") {
        closeList();
        out.push("<ul>");
        list = "ul";
      }
      const sub = (i === editAt && edit!.kind === "text" ? edit!.sub : isSub(line)) ? " sub" : "";
      // "- [ ] việc [hh:mm:ss]" (action items): click to tick, saved to the note (domain/output/todos.ts).
      // The index counts items in order, as setTodo does. Timestamps go after the last word, as on a point.
      const todo = /^\[([ xX])\]\s+(.*)$/.exec(m[2]!);
      if (todo) {
        const owner = todoOwner(todo[2]!, people, mid);
        const n = todoIndex++;
        if (!shown(owner) && i !== editAt) continue;
        // "Tôi …" reads as the user's own name once it is set (Cài đặt → Hồ sơ).
        const raw = todo[2]!;
        const text = owner?.toi ? raw.slice(0, owner.toi.at) + owner.label + raw.slice(owner.toi.at + owner.toi.len) : raw;
        const stamps = text.match(TS_RE) ?? [];
        const words = text
          .replace(TS_RE, "")
          .replace(/\s{2,}/g, " ")
          .trim();
        const done = todo[1] !== " ";
        out.push(
          `<li class="todo${sub}${done ? " done" : ""}"${at(i)}>${grip(i)}<span class="box" data-action="todo" data-i="${n}" role="checkbox" aria-checked="${done}" tabindex="0"` +
            ` aria-label="${esc(plain(toRuns(words)))}" title="${done ? tr("Mark as not done") : tr("Mark as done")}">${ICON.check}</span>` +
            `${i === editAt && edit!.kind === "text" ? `${editor()}${inline(stamps.join(" "))}` : what(i, inline([words, ...stamps].join(" ")))}</li>`,
        );
      } else if (i === editAt && edit!.kind === "text")
        out.push(`<li class="${sub.trim()}"${at(i)}>${grip(i)}${editor()} ${inline((m[2]!.match(TS_RE) ?? []).join(" "))}</li>`);
      else if (inTodos && isNoTodos(line)) out.push(edit?.kind === "todo" ? "" : `<li${at(i)}>${inline(m[2]!)}</li>`);
      else out.push(`<li class="${sub.trim()}"${at(i)}>${grip(i)}${what(i, inline(m[2]!))}</li>`);
      if (i === o.ask?.line) out.push(`<li class="line-ask${sub}" id="lineAsk">${o.ask.card}</li>`);
      if (i === editAt && edit!.kind === "below") out.push(newLine(!!todo, edit!.sub ? " sub" : ""));
    } else if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(line))) {
      if (list !== "ol") {
        closeList();
        out.push("<ol>");
        list = "ol";
      }
      out.push(`<li>${inline(m[1]!)}</li>`);
    } else if (!line.trim()) {
      closeList();
    } else {
      closeList();
      out.push(`<p>${inline(line)}</p>`);
    }
  }
  endTodos();
  closeList();
  if (edit && !editorShown) out.push(`<ul>${newLine(edit.kind === "todo")}</ul>`);
  return trusted(out.join("\n"));
}
