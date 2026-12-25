/**
 * Prints a page (domain/output/pdf.ts) to a PDF file with Chromium: nothing leaves the computer. The page is a temporary file
 * (a data: URL has a size limit a long transcript can reach) in a hidden window of its own, without scripts or preload.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BrowserWindow } from "electron";
import type { PdfPage } from "../../app/meeting-service.js";
import { replaceFile } from "../../adapters/storage/replace.js";

const inch = (mm: number) => mm / 25.4;

export async function writePdf(page: PdfPage, out: string): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-"));
  // Beside `out`, then renamed: a failed export never leaves half a file under the chosen name.
  const tmpOut = path.join(path.dirname(out), `.${path.basename(out)}.${process.pid}.tmp`);
  const w = new BrowserWindow({
    show: false,
    skipTaskbar: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false },
  });
  try {
    const file = path.join(dir, "page.html");
    fs.writeFileSync(file, page.html, { mode: 0o600 });
    await w.loadFile(file);
    const { margin, paper } = page.template;
    const pdf = await w.webContents.printToPDF({
      pageSize: paper,
      printBackground: true,
      margins: { top: inch(margin.top), bottom: inch(margin.bottom), left: inch(margin.side), right: inch(margin.side) },
      displayHeaderFooter: true,
      headerTemplate: page.header,
      footerTemplate: page.footer,
      generateTaggedPDF: true,
      generateDocumentOutline: true,
    });
    fs.writeFileSync(tmpOut, pdf);
    replaceFile(tmpOut, out);
  } finally {
    w.destroy();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(tmpOut, { force: true });
  }
}
