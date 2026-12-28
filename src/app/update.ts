/**
 * "A newer Gomnote is out". Checks latest.json (domain/update/release.ts) a little after launch, then once a day.
 *
 * Where the app can replace itself (`self`: installed on macOS, electron/main/self-update.ts) the new version is
 * downloaded in the background and installed on quit; the user is told once it is ready, and may restart at once.
 * Everywhere else, and when that fails, it only tells: banner on the home page, a line in the tray, a link.
 *
 * Never in the way of a meeting: no download while recording (the call keeps the bandwidth; it resumes after), and no
 * restart while a meeting is recorded or its notes are made. A failed check (offline, bad file) is logged and shows nothing.
 */
import { compareVersions, releaseToShow, type Release, type UpdateFile } from "../domain/update/release.js";
import type { PrefsFile } from "./prefs.js";

export const UPDATE_FIRST_MS = 20_000;
export const UPDATE_EVERY_MS = 24 * 3600_000;
/** Prepared in this many launches and still not installed: something keeps the installer from working, tell the user instead. */
export const UPDATE_TRIES = 3;

export interface SelfUpdate {
  /** Download, verify and hand over to the system's installer. Resolved = installed when the app quits. Abort stops the download. */
  prepare: (r: Release, file: UpdateFile, signal: AbortSignal) => Promise<void>;
  /** Quit, install, open again. */
  restart: () => void;
}

export interface UpdateDeps {
  /** This build's version (app.getVersion()). */
  current: string;
  fetch: () => Promise<Release>;
  prefs: PrefsFile;
  /** null = this copy cannot replace itself: only tell. */
  self: SelfUpdate | null;
  recording: () => boolean;
  /** Anything a restart would cut off: recording, making notes. */
  working: () => boolean;
  /** The release to show changed (null = none). `ready`: installed on quit. */
  onChange: (r: Release | null, ready: boolean) => void;
  log: (m: string) => void;
}

export class UpdateService {
  private latest: Release | null = null;
  private shown: { release: Release; ready: boolean } | null = null;
  /** Handed to the installer. */
  private ready: Release | null = null;
  /** "Later" on a version that is ready: hidden until the next launch (it is installed by then). */
  private hidden: string | null = null;
  /** Could not be prepared: told about like anywhere else; tried again at the next check. */
  private failed: string | null = null;
  private job: AbortController | null = null;
  private tried: { version: string; times: number } | null;
  private timers: NodeJS.Timeout[] = [];

  constructor(private readonly d: UpdateDeps) {
    this.tried = d.prefs.read().updateTried ?? null;
  }

  /** The newer release to tell the user about, or null. */
  get available(): Release | null {
    return this.shown?.release ?? null;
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

  /** Does not wait for a download it starts. */
  async check(): Promise<Release | null> {
    try {
      this.latest = await this.d.fetch();
      this.failed = null;
      this.d.log(`update: latest ${this.latest.version}, this ${this.d.current}`);
    } catch (e) {
      this.d.log(`update check failed: ${(e as Error).message}`);
      return this.available;
    }
    this.appChanged();
    this.publish();
    return this.available;
  }

  /** A recording started or ended, among others: the download makes way for it and goes on afterwards. Cheap, called often. */
  appChanged(): void {
    if (this.d.recording()) this.job?.abort();
    else if (!this.job && this.installable(this.latest)) void this.prepare(this.latest, this.latest.mac);
  }

  /** "Restart now". */
  restart(): void {
    if (!this.ready || !this.d.self) return;
    if (this.d.working()) this.d.log("update: not restarting, a meeting is being recorded or its notes are being made");
    else this.d.self.restart();
  }

  /** "Later": a version that is ready is installed on quit anyway; another one is not shown again (a later one is). */
  dismiss(): void {
    if (!this.shown) return;
    if (this.shown.ready) this.hidden = this.shown.release.version;
    else this.d.prefs.write({ updateSkipped: this.shown.release.version });
    this.publish();
  }

  /** Newer than this build (and than the one waiting), comes as a file this copy can install, and nothing failed so far. */
  private installable(r: Release | null): r is Release & { mac: UpdateFile } {
    if (!this.d.self || !r?.mac || r.version === this.failed) return false;
    if (compareVersions(r.version, this.ready?.version ?? this.d.current) <= 0) return false;
    return !(this.tried?.version === r.version && this.tried.times >= UPDATE_TRIES);
  }

  private async prepare(r: Release, file: UpdateFile): Promise<void> {
    const job = new AbortController();
    this.job = job;
    try {
      await this.d.self!.prepare(r, file, job.signal);
      this.ready = r;
      this.tried = { version: r.version, times: this.tried?.version === r.version ? this.tried.times + 1 : 1 };
      this.d.prefs.write({ updateTried: this.tried });
      this.d.log(`update: ${r.version} is installed when the app quits`);
    } catch (e) {
      if (job.signal.aborted) this.d.log("update: download paused");
      else {
        this.failed = r.version;
        this.d.log(`update: could not prepare ${r.version}: ${(e as Error).message}`);
      }
    }
    this.job = null;
    this.publish();
    this.appChanged(); // paused, and the recording ended meanwhile
  }

  private publish(): void {
    const next = this.toShow();
    if (
      next?.release.version === this.shown?.release.version &&
      next?.release.url === this.shown?.release.url &&
      next?.ready === this.shown?.ready
    )
      return;
    this.shown = next;
    this.d.onChange(next?.release ?? null, next?.ready ?? false);
  }

  private toShow(): { release: Release; ready: boolean } | null {
    if (this.ready) return this.ready.version === this.hidden ? null : { release: this.ready, ready: true };
    // Being downloaded, or waiting for the end of a recording: nothing to do for the user yet.
    if (!this.latest || this.installable(this.latest)) return null;
    const release = releaseToShow(this.d.current, this.latest, this.d.prefs.read().updateSkipped);
    return release && { release, ready: false };
  }
}
