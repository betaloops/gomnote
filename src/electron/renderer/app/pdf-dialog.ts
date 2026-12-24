/**
 * "Export PDF…": which parts of the meeting go into the file. Opens with the summary only: a transcript is dozens of pages,
 * and "My notes" are private, so neither is remembered from the last time.
 */
import { $, B, S } from "./state.js";
import { html, setHtml, type Html } from "./html.js";
import { ICON, toast, tr } from "./ui.js";

const PARTS = ["summary", "transcript", "notes"] as const;
type Part = (typeof PARTS)[number];

const box = (p: Part) => $<HTMLInputElement>(`#pdf-${p}`);

export function openPdfDialog(d: MeetingDetail): void {
  const dlg = $<HTMLDialogElement>("#pdfDialog");
  if (!dlg) return;
  const row = (p: Part, label: string, hint: string, on: boolean): Html =>
    html`<label class="dlg-check"><input type="checkbox" id="pdf-${p}"${on ? html` checked` : ""}><span><b>${label}</b><span>${hint}</span></span></label>`;
  S.pdfDlg = { id: d.id };
  setHtml(
    dlg,
    html`<h2 id="pdfTitle">${tr("Export PDF")}</h2>
    ${d.summary ? row("summary", tr("Summary and action items"), tr("The version shown now, ticks included."), true) : ""}
    ${d.segments.length ? row("transcript", tr("Transcript"), tr("The whole conversation, by speaker. A long meeting takes dozens of pages."), !d.summary) : ""}
    ${d.myNotes.trim() ? row("notes", tr("My notes"), tr("What you typed yourself, word for word."), false) : ""}
    ${S.st?.profileName.trim() ? "" : html`<div class="dlg-warn">${ICON.info}<span>${tr("You appear as “Me” in the file. Add your name in Settings → Profile so that readers know who it is.")}</span></div>`}
    <div class="dlg-foot"><button class="btn big" data-action="closePdf">${tr("Cancel")}</button>
    <button class="btn big primary" id="pdfSubmit" data-action="exportPdf">${tr("Export…")}</button></div>`,
  );
  dlg.setAttribute("aria-labelledby", "pdfTitle");
  if (!dlg.open) dlg.showModal();
  $("#pdfSubmit")?.focus();
}

export function closePdfDialog(): void {
  $<HTMLDialogElement>("#pdfDialog")?.close();
}

/** The parts ticked → main asks where to save. The dialog stays open when that is cancelled or fails. */
export async function exportPdf(): Promise<void> {
  const dlg = S.pdfDlg;
  const submit = $<HTMLButtonElement>("#pdfSubmit");
  if (!dlg || !submit || submit.disabled) return;
  const on = (p: Part) => !!box(p)?.checked;
  submit.disabled = true;
  try {
    const r = await B.exportPdf(dlg.id, { summary: on("summary"), transcript: on("transcript"), notes: on("notes") });
    if (r.ok) {
      if (S.pdfDlg === dlg) closePdfDialog();
      toast(tr("Saved {file}", { file: r.path!.split(/[\\/]/).pop()! }), 3500);
    } else if (!r.canceled) toast(r.error ?? tr("Could not export the PDF."), 5000);
  } catch (e) {
    toast((e as Error).message, 5000);
  } finally {
    submit.disabled = false;
  }
}

/** DOM listeners and setup of this module; app.ts calls it once, in order. */
export function installPdfDialog(): void {
  const d = $<HTMLDialogElement>("#pdfDialog");
  // Nothing ticked = nothing to export.
  d?.addEventListener("change", () => {
    const submit = $<HTMLButtonElement>("#pdfSubmit");
    if (submit) submit.disabled = !PARTS.some((p) => box(p)?.checked);
  });
  d?.addEventListener("close", () => {
    if (d.open) return; // opened again already
    S.pdfDlg = null;
    setHtml(d, "");
  });
}
