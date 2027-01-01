/** Helpers every view uses: i18n (`tr`), time formats, icons, toasts. */
import { $, S } from "./state.js";
import { EMPTY, html, setHtml, type Html } from "./html.js";

export const pad = (n: number) => String(n).padStart(2, "0");

// UI language (src/core/i18n/translate.ts; the renderer cannot import it, so `translate` is repeated here).
// The English text is the key; `tr` is not `t` because `t` is a common local name in this file.
const LANG = window.i18n.lang;

const DICT = window.i18n.dict;

export const LOCALE = LANG === "vi" ? "vi-VN" : "en-US";

export function tr(key: string, vars?: Record<string, string | number>): string {
  const e = DICT?.[key];
  let s = e === undefined ? key : typeof e === "string" ? e : Number(vars?.n) === 1 ? e.one : e.other;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
  return s;
}

/** Text and title / placeholder / aria-label of the static HTML (app.html), keyed by their English. */
export function translateStatic(root: Element): void {
  document.documentElement.lang = LANG;
  for (const el of root.querySelectorAll<HTMLElement>("[title], [placeholder], [aria-label]")) {
    for (const a of ["title", "placeholder", "aria-label"]) {
      const v = el.getAttribute(a);
      if (v) el.setAttribute(a, tr(v));
    }
  }
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const v = n.nodeValue?.trim();
    if (v) n.nodeValue = n.nodeValue!.replace(v, tr(v));
  }
}

export function clock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  return h ? `${h}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}` : `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
}

export function stamp(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
}

export function minutes(sec: number): string {
  if (sec < 60) return tr("{n} seconds", { n: Math.max(0, Math.round(sec)) });
  const m = Math.round(sec / 60);
  return m < 60
    ? tr("{n} min", { n: m })
    : `${tr("{n} hr", { n: Math.floor(m / 60) })} ${m % 60 ? tr("{n} min", { n: m % 60 }) : ""}`.trim();
}

/** Model sizes: GB with one decimal, MB under 1 GB (VAD is 2 MB, CAM++ 28 MB). */
export const gb = (b: number) =>
  b < 1e9
    ? `${Math.max(1, Math.round(b / 1e6)).toLocaleString(LOCALE)} MB`
    : `${(b / 1e9).toLocaleString(LOCALE, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} GB`;

export const pct = (t: { done: number; total: number }) => Math.round((t.done / t.total) * 100);

/** Model downloads (AppState.download): the one line the sidebar and the onboarding show. */
export function downloadTitle(d: DownloadSummary): string {
  switch (d.state) {
    case "downloading":
      return tr("Downloading models · {pct}%", { pct: d.pct });
    case "paused":
      return tr("Download paused while recording");
    case "retrying":
      return tr("No connection, retrying…");
    default:
      return tr("Model download failed");
  }
}

/** Time left, rounded up to minutes ("" while not known); `short` for the narrow sidebar ("~6 min"). */
export function etaText(d: DownloadSummary, short = false): string {
  if (d.state !== "downloading" || d.etaSec === null) return "";
  const n = Math.ceil(d.etaSec / 60);
  if (short) return d.etaSec < 60 ? tr("< 1 min") : tr("~{n} min", { n });
  return d.etaSec < 60 ? tr("less than a minute left") : tr("about {n} min left", { n });
}

const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

export function dayLabel(iso: string): string {
  const d = new Date(iso);
  const diff = Math.round((dayStart(new Date()) - dayStart(d)) / 86_400_000);
  if (diff === 0) return tr("Today");
  if (diff === 1) return tr("Yesterday");
  const year = d.getFullYear() !== new Date().getFullYear();
  if (LANG !== "vi") {
    return d.toLocaleDateString(LOCALE, { weekday: "long", month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}) });
  }
  const WEEKDAY = ["Chủ nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy"];
  return `${WEEKDAY[d.getDay()]}, ${pad(d.getDate())}/${pad(d.getMonth() + 1)}${year ? `/${d.getFullYear()}` : ""}`;
}

export const hhmm = (iso: string) => {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export const folders = (): Folder[] => S.st?.folders ?? [];

/** A meeting's folder; null for none or a folder deleted since. */
export const folderOf = (m: { folder: string | null }): Folder | null => folders().find((f) => f.id === m.folder) ?? null;

/** Summary templates, "general" first (src/app/templates.ts). */
export const templates = (): TemplateItem[] => S.st?.templates ?? [];

const knownTpl = (id: string | null | undefined): id is string => !!id && templates().some((x) => x.id === id);

/** Name of a template in the UI language; a version's own name for a user's template deleted since. */
export const templateName = (id: string, saved?: string | null): string => templates().find((x) => x.id === id)?.name ?? saved ?? id;

/** One icon per built-in template; a user's own has the plain one. */
export const templateIcon = (id: string): Html => TPL_ICON[id] ?? TPL_ICON.general!;
const TPL_ICON: Record<string, Html> = {
  general: html`<svg viewBox="0 0 16 16"><path d="M3 4h10M3 8h10M3 12h6"/></svg>`,
  daily: html`<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="2.8"/><path d="M8 1.6v1.2M8 13.2v1.2M1.6 8h1.2M13.2 8h1.2M3.5 3.5l.8.8M11.7 11.7l.8.8M12.5 3.5l-.8.8M4.3 11.7l-.8.8"/></svg>`,
  weekly: html`<svg viewBox="0 0 16 16"><rect x="2.2" y="3.2" width="11.6" height="10.4" rx="2"/><path d="M2.2 6.6h11.6M5.4 1.8v2.6M10.6 1.8v2.6"/></svg>`,
  "one-on-one": html`<svg viewBox="0 0 16 16"><circle cx="5" cy="5.6" r="2"/><circle cx="11" cy="5.6" r="2"/><path d="M1.6 12.8a3.4 3.4 0 0 1 6.4-1.6 3.4 3.4 0 0 1 6.4 1.6"/></svg>`,
  review: html`<svg viewBox="0 0 16 16"><path d="M2.4 3.2h11.2v7.6H7.2l-3 2.6v-2.6H2.4z"/><path d="M5.8 7l1.6 1.5 3-3"/></svg>`,
  brainstorm: html`<svg viewBox="0 0 16 16"><path d="M5.8 11.2C4.4 10.3 3.6 8.9 3.6 6.9a4.4 4.4 0 0 1 8.8 0c0 2-.8 3.4-2.2 4.3z"/><path d="M6.2 13.6h3.6"/></svg>`,
  client: html`<svg viewBox="0 0 16 16"><rect x="1.9" y="5" width="12.2" height="8.4" rx="1.6"/><path d="M5.6 5V3.4a1 1 0 0 1 1-1h2.8a1 1 0 0 1 1 1V5M1.9 8.8h12.2"/></svg>`,
  "interview-hiring": html`<svg viewBox="0 0 16 16"><rect x="2.6" y="1.9" width="10.8" height="12.2" rx="1.8"/><circle cx="8" cy="6.2" r="1.7"/><path d="M5.2 11.4a2.9 2.9 0 0 1 5.6 0"/></svg>`,
  "interview-user": html`<svg viewBox="0 0 16 16"><rect x="6" y="1.8" width="4" height="7.4" rx="2"/><path d="M3.6 7.4a4.4 4.4 0 0 0 8.8 0M8 11.8v2.4"/></svg>`,
};

/** The folder's default template, if it still exists; null = general. */
export const folderTemplate = (f: Folder | null): string | null => (knownTpl(f?.template) ? f!.template! : null);

/** Template a meeting's notes are made with now: its own, else its folder's, else general. */
export const templateOf = (m: { template: string | null; folder: string | null }): string =>
  knownTpl(m.template) ? m.template : (folderTemplate(folderOf(m)) ?? "general");

/** Folder selected in the sidebar, if it is a real folder (not "all" / "Chưa phân loại"). */
export const selFolder = (): Folder | null => (S.folderSel ? (folders().find((f) => f.id === S.folderSel) ?? null) : null);

/** How many avatar colours there are (app.css .tone0…). */
export const TONES = 8;

/** Avatar colour of someone with no place in a list: from the id, so it stays when the name or the order changes. */
export const tone = (id: string) => [...id].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) % 9973, 7) % TONES;

export function initials(name: string): string {
  const w = name.trim().split(/\s+/).filter(Boolean);
  if (!w.length) return "?";
  if (w.length === 1) return w[0]!.slice(0, 2).toUpperCase();
  const last = w[w.length - 1]!;
  if (/^\d+$/.test(last)) return (w[0]![0]! + last).toUpperCase().slice(0, 3);
  return (w[0]![0]! + last[0]!).toUpperCase();
}

/** `ms` 0 = stays until the next toast (work in progress). */
export function toast(msg: string, ms = 1800, button?: { action: string; label: string }): void {
  const t = $("#toast")!;
  if (button) setHtml(t, html`<span>${msg}</span><button data-action="${button.action}">${button.label}</button>`);
  else t.textContent = msg;
  t.hidden = false;
  clearTimeout((toast as unknown as { h?: number }).h);
  if (ms) (toast as unknown as { h?: number }).h = window.setTimeout(() => (t.hidden = true), ms);
}

export const ICON = {
  home: html`<svg viewBox="0 0 16 16"><path d="M2 7l6-5 6 5v6.5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z"/></svg>`,
  back: html`<svg viewBox="0 0 16 16"><path d="M10 3L5 8l5 5"/></svg>`,
  chev: html`<svg class="chev" viewBox="0 0 16 16"><path d="M6 3l5 5-5 5"/></svg>`,
  note: html`<svg viewBox="0 0 16 16"><rect x="3" y="1.8" width="10" height="12.4" rx="2.2"/><path d="M5.6 5.4h4.8M5.6 8h4.8M5.6 10.6h3"/></svg>`,
  sparkle: html`<svg viewBox="0 0 16 16"><path d="M7 3.2l1.3 3.5L11.8 8 8.3 9.3 7 12.8 5.7 9.3 2.2 8l3.5-1.3z"/><path d="M12.6 1.8v3M11.1 3.3h3"/></svg>`,
  redo: html`<svg viewBox="0 0 16 16"><path d="M13.2 8a5.2 5.2 0 1 1-1.6-3.7"/><path d="M13.4 2v2.9h-2.9"/></svg>`,
  grid: html`<svg viewBox="0 0 16 16"><rect x="2.5" y="2.5" width="4.4" height="4.4" rx="1.1"/><rect x="9.1" y="2.5" width="4.4" height="4.4" rx="1.1"/><rect x="2.5" y="9.1" width="4.4" height="4.4" rx="1.1"/><rect x="9.1" y="9.1" width="4.4" height="4.4" rx="1.1"/></svg>`,
  search: html`<svg viewBox="0 0 16 16"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5 14 14"/></svg>`,
  check: html`<svg viewBox="0 0 16 16"><path d="M3 8.5l3.2 3L13 4.8"/></svg>`,
  export: html`<svg viewBox="0 0 16 16"><path d="M8 11V2.5"/><path d="M4.8 5.7L8 2.5l3.2 3.2"/><path d="M3 11v2.5h10V11"/></svg>`,
  more: html`<svg class="solid" viewBox="0 0 16 16"><circle cx="3.5" cy="8" r="1.3"/><circle cx="8" cy="8" r="1.3"/><circle cx="12.5" cy="8" r="1.3"/></svg>`,
  side: html`<svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="13" height="11" rx="2.5"/><path d="M6 2.5v11"/></svg>`,
  /** What was said, in writing. */
  transcript: html`<svg viewBox="0 0 16 16"><path d="M4.4 2.2h7.2a2.3 2.3 0 0 1 2.3 2.3v4.6a2.3 2.3 0 0 1-2.3 2.3H8.2l-3 2.5v-2.5h-.8a2.3 2.3 0 0 1-2.3-2.3V4.5a2.3 2.3 0 0 1 2.3-2.3z"/><path d="M5.2 5.6h5.6M5.2 8.1h3.4"/></svg>`,
  gear: html`<svg viewBox="0 0 16 16"><path d="M6.32 1.72L9.68 1.72L9.95 3.4A5 5 0 0 1 11.01 4.01L12.6 3.4L14.28 6.32L12.96 7.39A5 5 0 0 1 12.96 8.61L14.28 9.68L12.6 12.6L11.01 11.99A5 5 0 0 1 9.95 12.6L9.68 14.28L6.32 14.28L6.05 12.6A5 5 0 0 1 4.99 11.99L3.4 12.6L1.72 9.68L3.04 8.61A5 5 0 0 1 3.04 7.39L1.72 6.32L3.4 3.4L4.99 4.01A5 5 0 0 1 6.05 3.4Z"/><circle cx="8" cy="8" r="2.2"/></svg>`,
  voice: html`<svg viewBox="0 0 16 16"><circle cx="8" cy="5.5" r="2.6"/><path d="M3 13.3v-.8a3.5 3.5 0 0 1 3.5-3.5h3a3.5 3.5 0 0 1 3.5 3.5v.8"/></svg>`,
  enter: html`<svg viewBox="0 0 16 16"><path d="M9.5 2.8h2.2a1.5 1.5 0 0 1 1.5 1.5v7.4a1.5 1.5 0 0 1-1.5 1.5H9.5M2.8 8h6.4M6.6 5.2L9.4 8l-2.8 2.8"/></svg>`,
  exit: html`<svg viewBox="0 0 16 16"><path d="M6.5 2.8H4.3a1.5 1.5 0 0 0-1.5 1.5v7.4a1.5 1.5 0 0 0 1.5 1.5h2.2M6.8 8h6.4M10.6 5.2L13.4 8l-2.8 2.8"/></svg>`,
  feedback: html`<svg viewBox="0 0 16 16"><path d="M2.4 3.2h11.2v7.6H7.2l-3 2.6v-2.6H2.4z"/><path d="M5.2 6h5.6M5.2 8.2h3.4"/></svg>`,
  upgrade: html`<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.2"/><path d="M8 11V5.2M5.5 7.6L8 5.1l2.5 2.5"/></svg>`,
  lock: html`<svg viewBox="0 0 16 16"><rect x="3" y="7" width="10" height="7" rx="1.8"/><path d="M5.2 7V5a2.8 2.8 0 0 1 5.6 0v2"/></svg>`,
  laptop: html`<svg viewBox="0 0 16 16"><rect x="3" y="3" width="10" height="7.2" rx="1.2"/><path d="M1.5 12.8h13"/></svg>`,
  unsynced: html`<svg viewBox="0 0 16 16"><path d="M4.6 12.2h6.6a2.8 2.8 0 0 0 .5-5.5 3.9 3.9 0 0 0-7.4-.6 3.1 3.1 0 0 0 .3 6.1z"/><path d="M2.5 14L13.5 2.5"/></svg>`,
  cloud: html`<svg viewBox="0 0 16 16"><path d="M4.6 12.2h6.6a2.8 2.8 0 0 0 .5-5.5 3.9 3.9 0 0 0-7.4-.6 3.1 3.1 0 0 0 .3 6.1z"/></svg>`,
  sync: html`<svg viewBox="0 0 16 16"><path d="M13.4 6.6A5.6 5.6 0 0 0 3.3 5M2.6 9.4A5.6 5.6 0 0 0 12.7 11"/><path d="M3.2 2.2V5H6M12.8 13.8V11H10"/></svg>`,
  chip: html`<svg viewBox="0 0 16 16"><rect x="4" y="4" width="8" height="8" rx="1.5"/><path d="M6.5 1.8V4M9.5 1.8V4M6.5 12v2.2M9.5 12v2.2M1.8 6.5H4M1.8 9.5H4M12 6.5h2.2M12 9.5h2.2"/></svg>`,
  user: html`<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.2"/><circle cx="8" cy="6.6" r="2"/><path d="M4.3 12.6a4.2 4.2 0 0 1 7.4 0"/></svg>`,
  info: html`<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.2"/><path d="M8 7.4v3.6"/><circle cx="8" cy="5.2" r=".5"/></svg>`,
  warn: html`<svg viewBox="0 0 16 16"><path d="M8 2.2l6.2 11H1.8z"/><path d="M8 6.6v3"/><circle cx="8" cy="11.6" r=".4"/></svg>`,
  play: html`<svg viewBox="0 0 16 16"><path d="M4 2.5l9 5.5-9 5.5z"/></svg>`,
  pause: html`<svg viewBox="0 0 16 16"><rect x="3" y="2.5" width="3.6" height="11" rx="1.2"/><rect x="9.4" y="2.5" width="3.6" height="11" rx="1.2"/></svg>`,
  stop: html`<svg viewBox="0 0 16 16"><rect x="2.5" y="2.5" width="11" height="11" rx="2.2"/></svg>`,
  close: html`<svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg>`,
  trash: html`<svg viewBox="0 0 16 16"><path d="M2.8 4.3h10.4M6 4.3V2.6h4v1.7M4.2 4.3l.6 9.1h6.4l.6-9.1M6.7 6.9v4M9.3 6.9v4"/></svg>`,
  folderAdd: html`<svg viewBox="0 0 16 16"><path d="M8.2 13H3.1a1.3 1.3 0 0 1-1.3-1.3V4.3A1.3 1.3 0 0 1 3.1 3h2.6a1 1 0 0 1 .8.4l1 1.3h5.4a1.3 1.3 0 0 1 1.3 1.3v2M12.2 9.8v4.4M10 12h4.4"/></svg>`,
  folderFull: html`<svg class="solid" viewBox="0 0 16 16"><path d="M1.6 6.1V4.2A1.4 1.4 0 0 1 3 2.8h2.7a1.2 1.2 0 0 1 .9.4l1 1.2H13a1.4 1.4 0 0 1 1.4 1.4v.3zM1.6 7.2h12.8v4.6a1.4 1.4 0 0 1-1.4 1.4H3a1.4 1.4 0 0 1-1.4-1.4z"/></svg>`,
  calendar: html`<svg viewBox="0 0 16 16"><rect x="2.2" y="2.6" width="11.6" height="11" rx="2"/><path d="M2.2 6h11.6M5.2 8.6h.01M8 8.6h.01M10.8 8.6h.01M5.2 11h.01M8 11h.01"/></svg>`,
  folder: html`<svg viewBox="0 0 16 16"><path d="M1.8 12.6V4.3a1.3 1.3 0 0 1 1.3-1.3h2.6a1 1 0 0 1 .8.4l1 1.3h5.4a1.3 1.3 0 0 1 1.3 1.3v6.6a1.3 1.3 0 0 1-1.3 1.3H3.1a1.3 1.3 0 0 1-1.3-1.3z"/></svg>`,
  tag: html`<svg viewBox="0 0 16 16"><path d="M2 2.5h5.3l6.4 6.4-4.8 4.8L2.5 7.3z"/><circle cx="5" cy="5" r=".9"/></svg>`,
  plus: html`<svg viewBox="0 0 16 16"><path d="M8 3v10M3 8h10"/></svg>`,
  grip: html`<svg class="solid" viewBox="0 0 16 16"><circle cx="5.7" cy="3.4" r="1.25"/><circle cx="10.3" cy="3.4" r="1.25"/><circle cx="5.7" cy="8" r="1.25"/><circle cx="10.3" cy="8" r="1.25"/><circle cx="5.7" cy="12.6" r="1.25"/><circle cx="10.3" cy="12.6" r="1.25"/></svg>`,
  wave: html`<svg viewBox="0 0 24 24"><path d="M2.5 10.5v3M6.3 8v8M10.1 4v16M13.9 8.5v7M17.7 5.5v13M21.5 10.5v3"/></svg>`,
  lines: html`<svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h9"/></svg>`,
  down: html`<svg viewBox="0 0 16 16"><path d="M8 2.8v10M4 9l4 4 4-4"/></svg>`,
  caret: html`<svg class="caret" viewBox="0 0 16 16"><path d="M4.5 6.5L8 10l3.5-3.5"/></svg>`,
};

export const WARN_TEXT: Record<Warn, string> = {
  "no-system-audio": tr(
    "No system audio (the “Them” side). Grant permission in System Settings → Privacy & Security → System Audio Recording, then reopen the app.",
  ),
  "no-mic": tr(
    "No microphone signal (the “Me” side). Usually the MacBook lid is closed (the built-in mic is off): use your headset mic. Or the Microphone permission is missing.",
  ),
  "low-disk": tr("The disk is almost full. Free up some space now: the recording stops by itself when there is none left."),
  "device-changed": tr("The audio device changed; recording followed it. The switch-over is recorded as silence."),
};

/** What sync has to say about a meeting (MeetingItem.sync), or that it is kept here. "" = nothing. */
export function syncText(m: MeetingItem): string {
  switch (m.sync) {
    case "keeping":
      return tr("Only on this computer from now on. The server and your other computers still have it until the server can be reached.");
    case "excluded":
      return tr("Not synced: it belongs to another account");
    case "kept":
      return tr("Not synced: it is now kept only on another computer, and this copy has changes of its own");
    case "unsent":
      return tr("Has changes that are not synced yet");
    case "too-large":
      return tr("Not synced: it is too large");
    case "newer":
      return tr("Not synced: it was changed by a newer version of the app. Update the app on this computer.");
    case "unreadable":
      return tr("Not synced: the version on the server cannot be read");
    case "broken":
      return tr("Not synced: its files on this computer cannot be read or written");
    default:
      return m.localOnly ? tr("Only on this computer") : "";
  }
}

export function syncMark(m: MeetingItem, words = false): Html {
  const text = syncText(m);
  if (!text) return EMPTY;
  const icon = m.localOnly ? ICON.laptop : ICON.unsynced;
  return words
    ? html`<span class="sync-mark">${icon}${text}</span>`
    : html`<span class="sync-mark" role="img" aria-label="${text}" title="${text}">${icon}</span>`;
}

/** The pipeline's headphone warning (note.json keeps it in the UI language of the run that wrote it). */
export const HEADPHONE = /tai nghe|headphones/i;

export const banner = (text: string) => html`<div class="banner">${ICON.warn}<span>${text}</span></div>`;

/** Effective status, including the queue (main knows; session.json says "stopped"). */
export function statusOf(m: { id: string; status: MeetingStatus }): MeetingStatus | "queued" {
  if (S.st?.recording?.id === m.id) return "recording";
  if (S.st?.processing?.id === m.id) return "processing";
  if (S.st?.queue.includes(m.id)) return "queued";
  return m.status;
}

/** DOM listeners and setup of this module; app.ts calls it once, in order. */
export function installUi(): void {
  translateStatic(document.body);
}
