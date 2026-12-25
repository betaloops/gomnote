/**
 * Put a finished temp file in its place, over the old one. On Windows the rename fails for a moment while another
 * program (antivirus, search indexer, a cloud drive) has either file open: tried again for about a second there.
 */
import fs from "node:fs";

const BUSY = new Set(["EPERM", "EACCES", "EBUSY"]);
const TRIES = 10;

export function replaceFile(tmp: string, file: string): void {
  for (let i = 1; ; i++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (e) {
      if (process.platform !== "win32" || i > TRIES || !BUSY.has((e as NodeJS.ErrnoException).code ?? "")) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * i); // the callers are synchronous
    }
  }
}
