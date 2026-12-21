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

export function env(name: string): string | undefined {
  return process.env[`${APP.envPrefix}_${name}`];
}

/** ~/Library/Application Support/<id> — macOS only in v1. */
export function appSupportDir(): string {
  return env("HOME_DIR") ?? path.join(os.homedir(), "Library", "Application Support", APP.id);
}
