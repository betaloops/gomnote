/**
 * Product identity — the ONLY place the product name lives.
 * Gomnote, at gomnote.app. Reference these
 * constants instead of writing the name or the domain anywhere else in code.
 */
import os from "node:os";
import path from "node:path";

export const APP = {
  /** Display name (UI, README, markdown footer). */
  name: "Gomnote",
  /** Lowercase id: package name, folders, bundle suffix. No diacritics. */
  id: "gomnote",
  /** Prefix for environment variables, e.g. GOMNOTE_MODELS_DIR. */
  envPrefix: "GOMNOTE",
  tagline: "gom cuộc họp thành ghi chú, hiểu cả khi bạn nói tiếng Việt xen tiếng Anh",
  /** Website and project mail domain. */
  domain: "gomnote.app",
} as const;

/** The newest release, as the website publishes it (domain/update/). */
export const UPDATE_URL = `https://${APP.domain}/latest.json`;

/**
 * The project's own server, for the optional account (docs/design/pro.md). null = this build has none: no Account in
 * Settings. Set it to `https://notes.${APP.domain}` once the server is live; <PREFIX>_CLOUD_URL overrides it (development).
 */
export const CLOUD_URL: string | null = null;

/** Where "Upgrade" goes: the website sells, the app handles no payment. `?feature=<id>` says what was locked. */
export const UPGRADE_URL = `https://${APP.domain}/pro`;

export function env(name: string): string | undefined {
  return process.env[`${APP.envPrefix}_${name}`];
}

/**
 * The app home: models, notes, recordings, data.
 * - macOS: ~/Library/Application Support/<id>
 * - Windows: %LOCALAPPDATA%\<id>, not %APPDATA% (Roaming): models are gigabytes, and a roaming profile
 *   (common on office domains) would copy them at every sign-in.
 */
export function appSupportDir(): string {
  const own = env("HOME_DIR");
  if (own) return own;
  if (process.platform === "win32") {
    return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"), APP.id);
  }
  return path.join(os.homedir(), "Library", "Application Support", APP.id);
}

/** File name of an executable we build (whisper-server, llama-server, mic-watch): `.exe` on Windows. */
export function exe(name: string): string {
  return process.platform === "win32" ? `${name}.exe` : name;
}
