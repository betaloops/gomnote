/**
 * The newest release as the server publishes it (UPDATE_URL, core/app.ts), and whether it is newer than
 * this build. What the app does with it: app/update.ts.
 *
 * latest.json:
 *   { "version": "0.2.0", "url": "https://gomnote.app/download", "notes": "",
 *     "platforms": {
 *       "darwin-arm64": { "version": "0.3.0", "notes": "Một dòng về bản này", "file": { "url": "https://….zip", "bytes": 123, "sha256": "…" } },
 *       "win32-x64": { "version": "0.2.0" } } }
 * Each platform (platformKey) has its own newest release; one that is not listed has none, so nothing is shown there.
 * `version` is x.y.z (a "v" in front is accepted); `url` must be https (the app opens it in the browser), a platform without
 * one uses the common one; `notes` is optional plain text. Extra fields are ignored, so the file can grow without breaking old builds.
 *
 * `file` is optional: what a copy that can replace itself installs. Missing or malformed = the app only tells about the version.
 *
 * `version` and `notes` at the top are for 0.1.0, which does not know `platforms`; read here only when there is no `platforms`.
 */
import { z } from "zod";

export interface Release {
  version: string;
  url: string;
  /** "" = none. */
  notes: string;
  file?: UpdateFile;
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
  file: z
    .object({
      url: z.url({ protocol: /^https$/ }),
      bytes: z.number().int().positive(),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
    })
    .optional()
    .catch(undefined),
});

const LatestSchema = z.looseObject({ platforms: z.record(z.string(), z.looseObject({})).optional() });

/** The name of a platform in latest.json, in Node's words: "darwin-arm64", "win32-x64", "linux-x64"… */
export const platformKey = (platform: string, arch: string): string => `${platform}-${arch}`;

/** latest.json → the newest release for `platform`, null = none there; anything malformed throws (a bad file must not show a banner). */
export function parseRelease(raw: unknown, platform: string): Release | null {
  const { platforms, ...common } = LatestSchema.parse(raw);
  const own = platforms ? platforms[platform] : { ...common, file: undefined };
  if (!own) return null;
  const r = ReleaseSchema.parse({ url: common.url, ...own });
  return { version: r.version.replace(/^v/, ""), url: r.url, notes: r.notes?.trim() ?? "", ...(r.file ? { file: r.file } : {}) };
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
