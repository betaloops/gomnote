/**
 * GET latest.json (domain/update/release.ts). One small request: no cookie, no id, nothing about the user or
 * the Mac; the User-Agent says only the app name and version.
 */
import { APP } from "../../core/app.js";
import { HttpError } from "../../core/errors.js";
import { parseRelease, type Release } from "../../domain/update/release.js";

export async function fetchLatest(url: string, o: { version: string; timeoutMs?: number }): Promise<Release> {
  const res = await fetch(url, {
    headers: { "User-Agent": `${APP.name}/${o.version}`, Accept: "application/json" },
    cache: "no-store",
    redirect: "follow",
    signal: AbortSignal.timeout(o.timeoutMs ?? 15_000),
  });
  if (!res.ok) throw new HttpError(res.status, `${url}: HTTP ${res.status}`);
  return parseRelease(await res.json());
}
