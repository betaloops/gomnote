/**
 * The newest release as the server publishes it (UPDATE_URL, core/app.ts), and whether it is newer than
 * this build. What the app does with it: app/update.ts.
 *
 * latest.json:
 *   { "version": "0.2.0", "url": "https://gomnote.app/download", "notes": "Một dòng về bản này" }
 * `version` is x.y.z (a "v" in front is accepted); `url` must be https (the app opens it in the browser);
 * `notes` is optional plain text. Extra fields are ignored, so the file can grow without breaking old builds.
 *
 * `mac` is optional: the same version as a .zip the macOS app installs by itself. release.sh prints it.
 *   "mac": { "url": "https://….zip", "bytes": 123, "sha256": "…" }
 * Missing or malformed = the app only tells about the version.
 */
import { z } from "zod";

export interface Release {
  version: string;
  url: string;
  /** "" = none. */
  notes: string;
  mac?: UpdateFile;
}

export interface UpdateFile {
  url: string;
  bytes: number;
  sha256: string;
}

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)$/;

const ReleaseSchema = z.object({
  version: z.string().regex(VERSION, "not x.y.z"),
  url: z.url({ protocol: /^https$/ }),
  notes: z.string().max(500).optional(),
  mac: z
    .object({
      url: z.url({ protocol: /^https$/ }),
      bytes: z.number().int().positive(),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
    })
    .optional()
    .catch(undefined),
});

/** latest.json → Release; anything else throws (a bad file must not show a banner). */
export function parseRelease(raw: unknown): Release {
  const r = ReleaseSchema.parse(raw);
  return { version: r.version.replace(/^v/, ""), url: r.url, notes: r.notes?.trim() ?? "", ...(r.mac ? { mac: r.mac } : {}) };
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
