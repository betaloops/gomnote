/**
 * The newest release as the website publishes it (UPDATE_URL, core/app.ts), and whether it is newer than
 * this build. The app only tells the user: no download, no install.
 *
 * latest.json:
 *   { "version": "0.2.0", "url": "https://gomnote.app/download", "notes": "Một dòng về bản này" }
 * `version` is x.y.z (a "v" in front is accepted); `url` must be https (the app opens it in the browser);
 * `notes` is optional plain text. Extra fields are ignored, so the file can grow without breaking old builds.
 */
import { z } from "zod";

export interface Release {
  version: string;
  url: string;
  /** "" = none. */
  notes: string;
}

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)$/;

const ReleaseSchema = z.object({
  version: z.string().regex(VERSION, "not x.y.z"),
  url: z.url({ protocol: /^https$/ }),
  notes: z.string().max(500).optional(),
});

/** latest.json → Release; anything else throws (a bad file must not show a banner). */
export function parseRelease(raw: unknown): Release {
  const r = ReleaseSchema.parse(raw);
  return { version: r.version.replace(/^v/, ""), url: r.url, notes: r.notes?.trim() ?? "" };
}

function parts(v: string): [number, number, number] | null {
  const m = VERSION.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** < 0: a older than b; 0: same; > 0: newer. A version that is not x.y.z counts as 0.0.0. */
export function compareVersions(a: string, b: string): number {
  const [x1, x2, x3] = parts(a) ?? [0, 0, 0];
  const [y1, y2, y3] = parts(b) ?? [0, 0, 0];
  return x1 - y1 || x2 - y2 || x3 - y3;
}

/** The release to tell the user about: newer than `current` and not the one they put aside ("Để sau"). */
export function releaseToShow(current: string, latest: Release, skipped?: string): Release | null {
  if (compareVersions(latest.version, current) <= 0) return null;
  if (skipped && compareVersions(latest.version, skipped) === 0) return null;
  return latest;
}
