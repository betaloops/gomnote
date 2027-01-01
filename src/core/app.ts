/**
 * Product identity — the ONLY place the product name lives.
 * Gomnote, at gomnote.app. Reference these
 * constants instead of writing the name or the domain anywhere else in code.
 */
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

/**
 * The project's own server, for the optional account (docs/design/pro.md). Signed out, the app only asks it for
 * the newest version (UPDATE_URL), and sends feedback when the user writes some.
 * <PREFIX>_CLOUD_URL overrides it (development); set but empty = a build without a server: no account in Settings.
 */
export const CLOUD_URL = `https://notes.${APP.domain}`;

/** The newest release (domain/update/). Asked with or without an account, and also when <PREFIX>_CLOUD_URL is set. */
export const UPDATE_URL = `${CLOUD_URL}/v1/latest.json`;

/** Where "Upgrade" goes: the website sells, the app handles no payment. `?feature=<id>` says what was locked. */
export const UPGRADE_URL = `https://${APP.domain}/pro`;

/** What leaves the computer, and every company that may get it. The app itself does not name the ones behind the project's own models. */
export const PRIVACY_URL = `https://${APP.domain}/privacy`;

/**
 * `file` (a module of ours, two folders deep) is in an installer's copy of the app: <resources>/app/dist/… (scripts/stage-app.mjs).
 * From the place of the code, so the CLI children, which have no Electron `app`, know it too.
 */
export function inInstalledApp(file: string): boolean {
  const root = path.resolve(path.dirname(file), "../..");
  return path.basename(root) === "app" && path.basename(path.dirname(root)).toLowerCase() === "resources";
}

/** Same answer as electron/main/installed.ts. */
export const INSTALLED = inInstalledApp(fileURLToPath(import.meta.url));

/**
 * The variables an installed app listens to: where its folders are, another latest.json (what it offers must still carry our signature),
 * and what the app hands its own CLI children. Every other one is for development. Whoever starts the app sets its environment, and the system
 * grants the app's microphone permission to what it does then: recording by itself (SELFTEST), running another program
 * (WHISPER_SERVER, MIC_WATCH…). See docs/design/release.md "Fuses".
 */
const INSTALLED_ENV: ReadonlySet<string> = new Set([
  "HOME_DIR",
  "MODELS_DIR",
  "OUTPUT_DIR",
  "RECORDINGS_DIR",
  "DATASET_DIR",
  "VOICES_FILE",
  "UPDATE_URL",
  "UI_LANG",
]);

/** <PREFIX>_<name>. Read ours through here; only what the app itself sets for its children (keys, RELAY_ENV) is read directly. */
export function env(name: string, installed = INSTALLED): string | undefined {
  if (installed && !INSTALLED_ENV.has(name)) return undefined;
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

/**
 * Windows: the id the taskbar, notifications and the app's registry entry go by; run from source (scripts/make-bundle-windows.mjs)
 * and installed (scripts/installer.nsi, which also puts it on the shortcuts). Same as the bundle ids on macOS. Never change the
 * installed one after the first release: shortcuts pinned to the taskbar carry it.
 */
export const APP_USER_MODEL_ID = `local.${APP.id}`;
export const INSTALLED_APP_ID = APP.domain.split(".").reverse().join(".");

/** File name of an executable we build (whisper-server, llama-server, mic-watch): `.exe` on Windows. */
export function exe(name: string): string {
  return process.platform === "win32" ? `${name}.exe` : name;
}
