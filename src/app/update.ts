/**
 * "A newer Gomnote is out". Checks latest.json
 * (domain/update/release.ts) a little after launch, then once a day; a newer version goes to the app state
 * (banner on the home page, a line in the tray). Never downloads or installs anything: the user opens the link.
 * A failed check (offline, site down, bad file) is logged and shows nothing.
 */
import { releaseToShow, type Release } from "../domain/update/release.js";
import type { PrefsFile } from "./prefs.js";

export const UPDATE_FIRST_MS = 20_000;
export const UPDATE_EVERY_MS = 24 * 3600_000;

export interface UpdateDeps {
  /** This build's version (app.getVersion()). */
  current: string;
  fetch: () => Promise<Release>;
  prefs: PrefsFile;
  /** The release to show changed (null = none). */
  onChange: (r: Release | null) => void;
  log: (m: string) => void;
}

export class UpdateService {
  private latest: Release | null = null;
  private shown: Release | null = null;
  private timers: NodeJS.Timeout[] = [];

  constructor(private readonly d: UpdateDeps) {}

  /** The newer release to tell the user about, or null. */
  get available(): Release | null {
    return this.shown;
  }

  start(o: { firstMs?: number; everyMs?: number } = {}): void {
    this.stop();
    const first = setTimeout(() => void this.check(), o.firstMs ?? UPDATE_FIRST_MS);
    const every = setInterval(() => void this.check(), o.everyMs ?? UPDATE_EVERY_MS);
    first.unref?.();
    every.unref?.();
    this.timers = [first, every];
  }

  stop(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  async check(): Promise<Release | null> {
    try {
      this.latest = await this.d.fetch();
      this.d.log(`update: latest ${this.latest.version}, this ${this.d.current}`);
    } catch (e) {
      this.d.log(`update check failed: ${(e as Error).message}`);
      return this.shown;
    }
    this.publish();
    return this.shown;
  }

  /** "Để sau": this version is not shown again (a later one is). */
  dismiss(): void {
    if (!this.shown) return;
    this.d.prefs.write({ updateSkipped: this.shown.version });
    this.publish();
  }

  private publish(): void {
    const next = this.latest ? releaseToShow(this.d.current, this.latest, this.d.prefs.read().updateSkipped) : null;
    if (next?.version === this.shown?.version && next?.url === this.shown?.url) return;
    this.shown = next;
    this.d.onChange(next);
  }
}
