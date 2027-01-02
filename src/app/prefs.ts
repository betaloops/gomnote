/**
 * app-state.json: small things the app remembers between launches (not settings: those are config.json).
 * Each caller owns its own keys; a write merges. Dev runs (isolated) read but never write.
 */
import fs from "node:fs";
import path from "node:path";
import type { OnboardingPref } from "./onboarding.js";

export type Bounds = { x: number; y: number; width: number; height: number };
export type Area = { x: number; y: number; width: number; height: number };

export interface Prefs {
  /** Last window size/position (normal, not fullscreen), restored on launch. */
  bounds?: Bounds;
  /** Layout generation the saved bounds belong to: bounds saved under another one are dropped once. */
  boundsV?: number;
  /** First-launch onboarding: "pending" until finished or skipped (onboarding.ts). */
  onboarding?: OnboardingPref;
  /** "System Audio Recording" was probed once: macOS has asked, probing again is silent. */
  systemAudioAsked?: boolean;
  /** Models whose download the user cancelled: not started again by themselves (app/models.ts). */
  modelsHeld?: string[];
  /** The user put off downloading the models the setup needs (onboarding): nothing downloads by itself until they press Download (app/models.ts). */
  modelsLater?: boolean;
  /** Models chosen before they were downloaded: they take over when they are here (app/models.ts). */
  modelsWanted?: { whisper?: string; llm?: string };
  /** The newer version the user put aside ("Để sau"): not shown again; a later one is (app/update.ts). */
  updateSkipped?: string;
  /** The version the app last prepared to install itself, and in how many launches: still not installed = stop trying (app/update.ts). */
  updateTried?: { version: string; times: number };
  /** The app restarted itself to update while its window was closed: the next launch leaves it closed too (electron/main.ts). When, epoch ms. */
  startHidden?: number;
  /** The account that was asked whether to turn sync on (app/sync.ts): asked once. */
  syncAsked?: string;
  /** The session ended while sync was on, and the user has neither signed in nor closed the notice since (app/sync.ts). */
  syncLapsed?: boolean;
}

export const BOUNDS_V = 2;

export class PrefsFile {
  constructor(
    private readonly file: string,
    private readonly readOnly: boolean,
  ) {}

  read(): Prefs {
    try {
      return JSON.parse(fs.readFileSync(this.file, "utf8")) as Prefs;
    } catch {
      return {};
    }
  }

  /** Merges into the file (each caller owns its own keys). */
  write(p: Partial<Prefs>): void {
    if (this.readOnly) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify({ ...this.read(), ...p }));
  }
}

/** The app window while the browser signs in: small, at the top right of its screen, mostly clear of the page behind it. */
export function cornerBounds(wa: Area): Bounds {
  const [width, height, gap] = [Math.min(340, wa.width), Math.min(480, wa.height), 16];
  return { x: wa.x + Math.max(0, wa.width - width - gap), y: wa.y + Math.min(gap, wa.height - height), width, height };
}

/**
 * Saved bounds if they still sit on a connected display (monitors change); otherwise a compact
 * window from the primary screen's height: 78% of it (600–760 px), width 1.4× that (900–1080 px).
 * MacBook 13" (1440×900 → work area ~875) gets ~950×680.
 * `workAreaOf(saved)` = work area of the display nearest the saved bounds (Electron's getDisplayMatching).
 */
export function windowBounds(
  prefs: Prefs,
  screens: { workAreaOf: (b: Bounds) => Area; primary: Area },
  useSaved = true,
): Partial<Bounds> & { width: number; height: number } {
  const saved = prefs.boundsV === BOUNDS_V ? prefs.bounds : undefined;
  if (saved && useSaved) {
    const wa = screens.workAreaOf(saved);
    const visible =
      saved.x < wa.x + wa.width - 80 && saved.x + saved.width > wa.x + 80 && saved.y >= wa.y - 10 && saved.y < wa.y + wa.height - 80;
    if (visible) return { ...saved, width: Math.min(saved.width, wa.width), height: Math.min(saved.height, wa.height) };
  }
  const wa = screens.primary;
  const height = Math.min(wa.height, Math.max(600, Math.min(760, Math.round(wa.height * 0.78))));
  const width = Math.min(wa.width, Math.max(900, Math.min(1080, Math.round(height * 1.4))));
  return { width, height };
}
