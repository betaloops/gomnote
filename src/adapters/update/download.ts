/** The file of a newer version, kept in `dir` as <id>-<version>.zip until that version runs. */
import fs from "node:fs";
import path from "node:path";
import { APP } from "../../core/app.js";
import { compareVersions, type UpdateFile } from "../../domain/update/release.js";
import { downloadFile, type DownloadOptions } from "../download.js";

const FILE = new RegExp(`^${APP.id}-(\\d+\\.\\d+\\.\\d+)\\.zip(\\.part)?$`);

/** Remove the downloads `drop` says yes to. Only files this module named. */
function prune(dir: string, drop: (version: string) => boolean): void {
  if (!fs.existsSync(dir)) return;
  for (const f of fs.readdirSync(dir)) {
    const version = FILE.exec(f)?.[1];
    if (version && drop(version)) fs.rmSync(path.join(dir, f), { force: true });
  }
}

/** At launch: what this version was installed from, and anything older. */
export function pruneInstalled(dir: string, current: string): void {
  prune(dir, (v) => compareVersions(v, current) <= 0);
}

/** → the verified .zip. An interrupted download is resumed. */
export async function downloadUpdate(version: string, file: UpdateFile, dir: string, o: DownloadOptions = {}): Promise<string> {
  prune(dir, (v) => v !== version);
  const dest = path.join(dir, `${APP.id}-${version}.zip`);
  await downloadFile({ name: `${APP.name} ${version}`, ...file }, dest, o);
  return dest;
}
