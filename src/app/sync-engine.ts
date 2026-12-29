/**
 * Sends and receives (docs/design/sync.md "Sending and receiving"). One pass: what changed on the server is noted, then the
 * library (folders, terms, contacts…; sync-library.ts) and every meeting that differs is fetched, merged, written here and sent. Each step can be repeated: after a crash, a
 * lost answer or a refusal the next pass goes on from what is saved in `sync/`.
 *
 * What the user wants is in the files (`localOnly` in session.json) or saved at once (a deletion), so it survives being
 * offline. Nothing here deletes a meeting unless the user did, in the app, on some computer; what is deleted goes to the Trash.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import type { CloudClient, ItemOp, SyncItem } from "../core/cloud.js";
import { HttpError } from "../core/errors.js";
import { t } from "../core/i18n/index.js";
import {
  API_KEYS,
  NewerPartError,
  parsePart,
  SYNC_KINDS,
  syncKindOf,
  type Contents,
  type InfoPart,
  type ItemState,
  type KeysPart,
  PART_SCHEMA,
  type PartName,
  type SyncBase,
  type SyncKind,
} from "../core/schema/sync.js";
import type { LibraryPart } from "../core/schema/sync-library.js";
import { conflictLabel, mergeMeeting, mergeText, same } from "../domain/sync/merge.js";
import { titleOf, toContents, toFiles, versionIds, withSkipped, type MeetingFiles } from "../domain/sync/parts.js";
import { summaryVersions } from "../domain/output/markdown.js";
import { compareVersions } from "../domain/update/release.js";
import { fromBase64 } from "../adapters/cloud/crypto.js";
import { decodePart, encodePart } from "../adapters/cloud/parts.js";
import { updateSession, writeUserNotes } from "../adapters/storage/sessions.js";
import { SyncStateRepo, SyncStore } from "../adapters/storage/sync-state.js";
import type { SyncMark, SyncStatus } from "../electron/ipc/views.js";
import type { AccountService } from "./account.js";
import { defaultTitle } from "./meetings.js";
import {
  filesOf,
  findAgain,
  findMeetings,
  freeId,
  hasNote,
  hasRecording,
  readMeeting,
  renameToId,
  signature,
  writeMeeting,
  type Found,
} from "./sync-files.js";
import type { SyncedKeys } from "./sync-keys.js";
import { Library, LIBRARY, type LibraryDeps } from "./sync-library.js";

/** Asks for changes this often while the app runs. */
const EVERY_MS = 5 * 60_000;
const EDIT_MS = 3000;
/** After the last key in "My notes". */
export const NOTES_MS = 10_000;
const FOCUS_MS = 60_000;
const RETRY_MS = 30_000;
const RETRY_MAX_MS = 15 * 60_000;
/** Meetings at once, and how many new ones are asked for in one request. */
const AT_ONCE = 4;
const GROUP = 8;
const FETCH_MAX = 40;
/** Refused by a newer edit this many times in one pass: the rest waits for the next one. */
const ROUNDS = 5;
const RESTORE_MS = 30 * 24 * 3600_000;
/** This many meetings gone at once are not deletions: the disk is not connected, or the folder was moved. */
const MANY = 3;
/** The server takes no more in one part. */
const MAX_PART = 10 * 1024 * 1024;

/** This computer's part in the account's sync; from SyncService. */
export interface SyncKeys {
  origin: string;
  userId: string;
  workspaceId: string;
  epoch: string;
  deviceId: string;
  workspaceKeys: Record<string, string>;
}

export interface EngineDeps {
  account: Pick<AccountService, "features" | "call">;
  client: Pick<CloudClient, "syncChanges" | "fetchParts" | "putPart" | "changeItem">;
  /** null = sync is off here, or signed out. */
  keys: () => SyncKeys | null;
  /** The server knows other keys or another `epoch`: ask again (SyncService.check). */
  recheck: () => Promise<void>;
  /** `<app home>/sync` */
  home: string;
  root: () => string;
  notesDir: () => string;
  library: LibraryDeps;
  apiKeys: Pick<SyncedKeys, "isUsed" | "changed" | "merge" | "sending" | "agreed">;
  /** The user's choice on this computer; asked again before each part is sent. */
  syncs: (kind: SyncKind) => boolean;
  computerName: string;
  appVersion: string;
  /** Recorded, processed or waiting for it: its files belong to someone else. */
  busy: (id: string) => boolean;
  /** Meeting whose "My notes" has the cursor. */
  editing: () => string | null;
  trash: (file: string) => Promise<void>;
  /** Meetings changed on disk. */
  changed: () => void;
  /** Files of the library changed on disk. */
  libraryChanged: () => void;
  onStatus: () => void;
  /** Something the user should know once. */
  notice: (text: string) => void;
  log: (m: string) => void;
  sleep?: (ms: number) => Promise<void>;
}

/** Ends the pass; `text` says why, for the status line. */
class Stop extends Error {}
/** The keys or the epoch changed: from the start. */
class Restart extends Error {}
/** Changed on the server since the list was made: this meeting in the next round. */
class Later extends Error {}
/** No answer, or not a usable one. */
class NoAnswer extends Error {}

const isNew = (p: ItemState["parts"][string]) => p.rev > Math.abs(p.have);
const isMeeting = (id: string) => id !== LIBRARY;
const libraryOf = (d: EngineDeps) => new Library(d.library, { root: d.root(), computer: d.computerName, busy: d.busy });
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class SyncEngine {
  private store: SyncStore | null = null;
  private storeOf = "";
  private lock: Promise<unknown> = Promise.resolve();
  private timer: NodeJS.Timeout | null = null;
  private timerAt = 0;
  private queued: Promise<void> | null = null;
  private failures = 0;
  private lastRun = 0;
  private stopped = false;
  private progress: { done: number; total: number } | null = null;
  private syncedAt: string | null = null;
  private problem: string | null = null;
  /** On their way to the Trash right now, moved by the app: not touched here. */
  private readonly inTrash = new Set<string>();
  private startedFor = "";

  constructor(private readonly d: EngineDeps) {}

  // ── when ──

  /** The account or the keys changed; also at launch. */
  start(): void {
    this.stopped = false;
    const k = this.d.keys();
    const now = k ? JSON.stringify([k.userId, k.workspaceId, k.epoch, this.d.account.features.sync]) : "";
    if (now !== this.startedFor) {
      this.startedFor = now;
      this.clear();
      if (this.open()) this.schedule(500);
    }
    this.d.onStatus();
  }

  /** Sync is about to end here: turned off, removed from the list, deleted, started over. Not signing out. */
  leaving(wiped: boolean): void {
    const s = this.open();
    if (wiped) s?.reset("");
    if (s?.state) s.saveState({ ...s.state, off: true });
    this.store = null; // also ends the pass under way
  }

  /** The app quits. */
  stop(): void {
    this.stopped = true;
    this.clear();
  }

  /** Something changed here. While the server cannot be reached this does not make it try sooner. */
  edited(ms = EDIT_MS): void {
    if (!this.d.keys()) return;
    const from = this.failures ? this.timerAt - Date.now() : 0;
    this.schedule(Math.max(ms, from), ms === NOTES_MS);
  }

  /** What this computer syncs was changed. */
  choiceChanged(): void {
    this.edited(0);
  }

  /** The window has the focus again. */
  focused(): void {
    if (this.d.keys() && Date.now() - this.lastRun >= FOCUS_MS) this.schedule(0);
  }

  private clear(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** The earlier of two times counts, except while typing (`push`): then the last key does. */
  private schedule(ms: number, push = false): void {
    if (this.stopped) return;
    const at = Date.now() + ms;
    if (this.timer && !push && this.timerAt <= at) return;
    this.clear();
    this.timerAt = at;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run();
    }, ms);
    this.timer.unref?.();
  }

  /** One pass, never throws. Asked for while one is waiting to start: that one. */
  run(): Promise<void> {
    this.queued ??= this.exclusive(async () => {
      this.queued = null;
      if (this.stopped || !this.d.keys()) return;
      this.lastRun = Date.now();
      const before = this.problem;
      try {
        await this.pass();
        this.failures = 0;
        this.syncedAt = new Date().toISOString();
      } catch (e) {
        this.failures++;
        const status = e instanceof HttpError ? e.status : 0;
        this.problem =
          e instanceof Stop
            ? e.message
            : status === 401
              ? t("Your session has ended. Sign in again.")
              : t("The server cannot be reached. Everything works; it is tried again later.");
        this.d.log(`sync: stopped: ${(e as Error).message}`);
      } finally {
        this.progress = null;
        if (this.failures || this.problem !== before) this.d.changed(); // which meetings have unsent edits is shown on them
        this.schedule(this.failures ? Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** (this.failures - 1)) : EVERY_MS);
        this.d.onStatus();
      }
    });
    return this.queued;
  }

  private exclusive<T>(f: () => Promise<T>): Promise<T> {
    const r = this.lock.then(f);
    this.lock = r.catch(() => {});
    return r;
  }

  // ── what the app shows ──

  get status(): SyncStatus | null {
    const s = this.open();
    if (!s) return null;
    return {
      progress: this.progress,
      syncedAt: this.syncedAt,
      problem: this.problem,
      excluded: s.state?.excluded.filter(isMeeting).length ?? 0,
      libraryExcluded: !!s.state?.excluded.includes(LIBRARY),
      deleted: this.deleted().length,
    };
  }

  /** Something to say about one meeting; null = nothing (synced, or sync is off). */
  mark(f: Found): SyncMark | null {
    const s = this.open();
    const uid = f.meta.uid;
    if (!s?.state || !uid) return null;
    const st = s.items.get(uid);
    if (f.meta.localOnly) return st?.seq && !st.kept ? "keeping" : "local-only";
    if (s.state.excluded.includes(uid)) return "excluded";
    if (st?.problem) return st.problem;
    return this.problem && f.meta.note && (!st || st.sig !== signature(f)) ? "unsent" : null;
  }

  deleted(): { uid: string; title: string; createdAt: string; deletedAt: string }[] {
    const from = Date.now() - RESTORE_MS;
    return [...(this.open()?.items ?? [])]
      .flatMap(([uid, x]) =>
        x.deletedAt && !x.purged && x.createdAt && Date.parse(x.deletedAt) > from
          ? [{ uid, title: x.title, createdAt: x.createdAt, deletedAt: x.deletedAt }]
          : [],
      )
      .sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
  }

  /** The server has this meeting: deleting it deletes it everywhere, once signed in again if signed out. */
  isSynced(uid: string | undefined): boolean {
    return this.onServer(uid, false);
  }

  /** The server had this meeting when sync was turned off here. */
  wasSynced(uid: string | undefined): boolean {
    return this.onServer(uid, true);
  }

  private onServer(uid: string | undefined, off: boolean): boolean {
    const now = this.open();
    return (now ? [now] : new SyncStateRepo(this.d.home).all()).some((s) => {
      const st = uid ? s.items.get(uid) : undefined;
      return !!s.state?.off === off && !!st?.seq && !st.keptBy && !st.deletedAt;
    });
  }

  // ── what the user asks for ──

  /**
   * Before its files go to the Trash: saved first, and for every account that has it, signed in or not. Where sync was turned
   * off, it is only gone from here: turned on again, it comes back.
   */
  deleting(uid: string): void {
    this.inTrash.add(uid);
    this.eachStore(uid, (st, off) => {
      if (!off) st.deleting = true;
    });
  }

  /** `done` false: they could not be moved, the meeting stays. */
  deletedHere(uid: string, done: boolean): void {
    this.eachStore(uid, (st, off) => {
      if (off) Object.assign(st, done ? { dir: null, sig: "" } : {});
      else if (done) Object.assign(st, { removed: true, dir: null });
      else st.deleting = false;
    });
    this.inTrash.delete(uid);
    this.edited(500);
  }

  private eachStore(uid: string, f: (st: ItemState, off: boolean) => void): void {
    const now = this.open();
    for (const s of [...(now ? [now] : []), ...new SyncStateRepo(this.d.home).all().filter((x) => x.dir !== now?.dir)]) {
      if (!s.items.has(uid)) continue;
      f(s.item(uid), !!s.state?.off);
      s.saveItem(uid);
    }
  }

  /** "Recently deleted" → "Restore": the notes come back on every computer. Null = done, else what went wrong. */
  restore(uid: string): Promise<string | null> {
    return this.now(uid, "restore");
  }

  /** "Sync this meeting" for one that is left out. (`localOnly` is in its session.json: the next pass sees it.) */
  async syncAgain(uid: string): Promise<string | null> {
    this.include(uid);
    if (this.open()?.items.get(uid)?.problem === "kept") return this.now(uid, "release");
    this.edited(0);
    return null;
  }

  private async now(uid: string, op: ItemOp): Promise<string | null> {
    const r = await this.exclusive(async () => {
      const ctx = this.context();
      if (!ctx) return t("Sync is off on this computer.");
      try {
        await ctx.change(uid, op);
        return null;
      } catch (e) {
        this.d.log(`sync: ${op}: ${(e as Error).message}`);
        const code = e instanceof HttpError ? e.status : 0;
        return code === 410
          ? t("Its notes are no longer on the server.")
          : code === 403
            ? t("Your account cannot use this feature now.")
            : t("Could not reach the server. Nothing has changed; try again later.");
      }
    });
    if (!r) await this.run();
    this.d.onStatus();
    return r;
  }

  /** What is here of another account may be sent to this one after all: all of it, or one meeting. */
  include(uid?: string): void {
    const s = this.open();
    if (!s?.state?.excluded.length) return;
    s.saveState({ ...s.state, excluded: uid ? s.state.excluded.filter((x) => x !== uid) : [] });
    this.edited(0);
    this.d.onStatus();
  }

  // ── one pass ──

  /** State of the account signed in; made the first time. */
  private open(): SyncStore | null {
    const k = this.d.keys();
    if (!k) return (this.store = null);
    const name = JSON.stringify([k.origin, k.userId, k.workspaceId]);
    if (this.store && this.storeOf === name) return this.store;
    const repo = new SyncStateRepo(this.d.home);
    this.store = repo.open(k);
    this.storeOf = name;
    this.problem = this.syncedAt = null;
    this.failures = 0;
    if (!this.store.state) {
      // Another account was synced here: what is here does not go to this one unless the user says so.
      const other = repo.all().length > 0;
      const excluded = other
        ? [...findMeetings(this.d.root()).keys(), ...(libraryOf(this.d).isUsed || this.d.apiKeys.isUsed ? [LIBRARY] : [])]
        : [];
      this.store.saveState({ version: 1, epoch: k.epoch, seq: 0, excluded, off: false, leftOut: [] });
    }
    if (this.store.state?.off) this.store.saveState({ ...this.store.state, off: false });
    // What this app could not read before, it may read after an update.
    for (const [uid, st] of this.store.items) {
      const keys = st.parts[API_KEYS];
      if (keys && keys.have < 0) keys.have = 0; // not in `problem`, which is about the lists
      if (st.problem !== "newer" && st.problem !== "unreadable") continue;
      Object.assign(st, { problem: null, sig: "" });
      for (const p of Object.values(st.parts)) p.have = 0;
      this.store.saveItem(uid);
    }
    return this.store;
  }

  private context(): Pass | null {
    const store = this.open();
    const keys = this.d.keys();
    return store && keys ? new Pass(this.d, store, keys, this.inTrash, () => this.stopped || this.store !== store) : null;
  }

  private async pass(): Promise<void> {
    for (let i = 0; ; i++) {
      const ctx = this.context();
      if (!ctx) return;
      try {
        await ctx.run((done, total) => {
          this.progress = total ? { done, total } : null;
          this.d.onStatus();
        });
        this.problem = ctx.problem;
        if (ctx.unfinished) this.schedule(EDIT_MS);
        return;
      } catch (e) {
        if (!(e instanceof Restart) || i >= 2) throw e;
        this.d.log(`sync: ${e.message}: starting again`);
        await this.d.recheck();
      }
    }
  }
}

/** The state of one pass. */
class Pass {
  problem: string | null = null;
  private again = false;
  /** Other computers were faster each time: soon once more. */
  unfinished = false;
  private canSend: boolean;
  private readonly keys = new Map<string, Uint8Array>();
  /** Fetched ahead for a group of meetings: "item part revision" → content. */
  private readonly ahead = new Map<string, unknown>();
  private readonly refused = new Set<string>();
  /** Kinds this computer does not sync, as of this round. */
  private leftOut: ReadonlySet<SyncKind> = new Set();
  private readonly me: { id: string; name: string };

  constructor(
    private readonly d: EngineDeps,
    private readonly store: SyncStore,
    private readonly k: SyncKeys,
    private readonly inTrash: ReadonlySet<string>,
    private readonly stopped: () => boolean,
  ) {
    this.canSend = d.account.features.sync === "available";
    if (!this.canSend) this.problem = t("Your access to this feature has ended. New edits are not sent.");
    this.me = { id: k.deviceId, name: d.computerName };
    for (const [v, key] of Object.entries(k.workspaceKeys)) this.keys.set(v, fromBase64(key));
  }

  /** Signed out, another account, or quitting: nothing more is sent or written. */
  private check(): void {
    const now = this.stopped() ? null : this.d.keys();
    if (!now || now.userId !== this.k.userId || now.workspaceId !== this.k.workspaceId) throw new Stop(t("Sync is off on this computer."));
    if (now.epoch !== this.k.epoch) throw new Restart("the keys changed");
  }

  private async call<T>(run: (token: string) => Promise<T>): Promise<T> {
    this.check();
    try {
      const r = await this.d.account.call(run);
      this.check();
      return r;
    } catch (e) {
      if (e instanceof HttpError && ["epoch_changed", "not_set_up", "unknown_key", "device_required"].includes(e.code ?? ""))
        throw new Restart(e.code);
      if (e instanceof HttpError || e instanceof Stop || e instanceof Restart) throw e;
      throw new NoAnswer((e as Error).message);
    }
  }

  async run(progress: (done: number, total: number) => void): Promise<void> {
    let done = 0;
    for (let round = 0; ; round++) {
      await this.receive();
      this.choose();
      this.again = false;
      await this.library(); // before the meetings: their folders and contacts
      await this.apiKeys();
      const { groups, count } = this.todo();
      const total = done + count;
      if (count) progress(done, total);
      // `ready` one by one: a failed one must not leave others running after the pass has ended.
      let failed: { e: unknown } | null = null;
      const worker = async () => {
        for (let g = groups.shift(); g && !failed; g = groups.shift()) {
          try {
            await this.fetchAhead(g);
            for (const m of g) {
              if (failed) return;
              await this.one(m.uid, m.found);
              progress(++done, total);
            }
          } catch (e) {
            failed ??= { e };
          } finally {
            for (const m of g) for (const key of [...this.ahead.keys()]) if (key.startsWith(`${m.uid} `)) this.ahead.delete(key);
          }
        }
      };
      await Promise.all(Array.from({ length: AT_ONCE }, worker));
      if (failed) throw (failed as { e: unknown }).e;
      if (!this.again) return;
      if (round >= ROUNDS - 1) {
        this.unfinished = true;
        return;
      }
      // Two computers refusing each other: not at the same moment again.
      await (this.d.sleep ?? wait)(200 + Math.random() * 1300);
    }
  }

  // ── what this computer syncs ──

  /**
   * A part left out keeps the revision and the base it had (`have` is not raised), so once it is synced again it is fetched and
   * merged like after a long time offline. Its edits here are in no signature: every meeting is compared then.
   */
  private choose(): void {
    const now = SYNC_KINDS.filter((k) => !this.d.syncs(k));
    const s = this.store.state!;
    this.leftOut = new Set(now);
    if (same(now, s.leftOut)) return;
    if (s.leftOut.some((k) => !now.includes(k as SyncKind)))
      for (const [uid, st] of this.store.items) {
        st.sig = "";
        this.store.saveItem(uid);
      }
    this.store.saveState({ ...s, leftOut: now });
  }

  private isLeftOut(part: string): boolean {
    const kind = syncKindOf(part);
    return !!kind && this.leftOut.has(kind);
  }

  /** Parts to fetch: newer on the server, and synced here. */
  private news(st: ItemState): ItemState["parts"][string][] {
    return Object.entries(st.parts).flatMap(([n, p]) => (isNew(p) && !this.isLeftOut(n) ? [p] : []));
  }

  // ── receiving: what changed ──

  private async receive(): Promise<void> {
    if (this.store.state!.epoch !== this.k.epoch) this.store.reset(this.k.epoch);
    let at = this.store.state!.seq;
    let again = false;
    for (;;) {
      const c = await this.call((token) => this.d.client.syncChanges(token, at));
      if (c.epoch !== this.k.epoch) throw new Restart("the synced data was started over");
      if (c.minApp && compareVersions(this.d.appVersion, c.minApp) < 0)
        throw new Stop(t("Meetings were synced by a newer version. Update the app to go on."));
      const touched = new Set<string>();
      for (const i of c.items) if (SyncStore.isId(i.id)) touched.add(this.noteItem(i));
      for (const p of c.parts) {
        if (!SyncStore.isId(p.item)) continue;
        touched.add(p.item);
        const st = this.store.item(p.item);
        const old = st.parts[p.part];
        // Revisions start again after the content was deleted (kept on one computer, then synced again). What else is known
        // of it may be gone too, and nothing says which parts: everything is listed once more, from the start.
        const restarted = !!old && p.revision <= old.rev && p.seq > old.seq;
        if (restarted) {
          again = true;
          st.parts = {};
          this.store.saveState({ ...this.store.state!, seq: 0 });
        }
        st.parts[p.part] = { rev: p.revision, seq: p.seq, key: p.keyVersion, device: p.device, have: restarted ? 0 : (old?.have ?? 0) };
        st.seq = Math.max(st.seq, p.seq);
      }
      for (const uid of touched) this.store.saveItem(uid);
      // What is left to do is in the meetings' own state by now.
      if (!again) this.store.saveState({ ...this.store.state!, seq: c.next });
      at = c.next;
      if (c.more) continue;
      if (!again) return;
      again = false;
      at = 0;
    }
  }

  private noteItem(i: SyncItem): string {
    const st = this.store.item(i.id);
    st.seq = Math.max(st.seq, i.seq);
    Object.assign(st, { deletedAt: i.deletedAt, purged: i.purged, keptBy: i.keptBy });
    if (i.purged || i.keptBy) st.parts = {};
    return i.id;
  }

  /** delete, restore, keep, release. Its answer is the new state. */
  async change(uid: string, op: ItemOp): Promise<void> {
    const st = this.store.item(uid);
    const item = await this.call((token) => this.d.client.changeItem(token, { item: uid, op, epoch: this.k.epoch, seen: st.seq }));
    if (item) this.noteItem(item);
    this.store.saveItem(uid);
  }

  // ── which meetings ──

  private todo(): { groups: { uid: string; found: Found[] }[][]; count: number } {
    const here = findMeetings(this.d.root());
    this.checkFolders(here);
    const s = this.store;
    const st = s.state!;
    const excluded = st.excluded.filter((uid) => !isMeeting(uid) || !s.items.get(uid)?.seq);
    if (excluded.length !== st.excluded.length) s.saveState({ ...st, excluded });
    const own: { uid: string; found: Found[] }[] = [];
    for (const [uid, found] of here)
      if (SyncStore.isId(uid) && isMeeting(uid) && !excluded.includes(uid) && this.differs(uid, found)) own.push({ uid, found });
    const away = [...s.items]
      .filter(([uid, x]) => isMeeting(uid) && !here.has(uid) && this.isWanted(x))
      .sort((a, b) => b[1].seq - a[1].seq)
      .map(([uid]) => ({ uid, found: [] }));
    const groups = own.map((x) => [x]);
    for (let i = 0; i < away.length; i += GROUP) groups.push(away.slice(i, i + GROUP));
    return { groups, count: own.length + away.length };
  }

  /** The recordings or the notes folder is gone (moved, disk not connected): not a deletion, and no reason to fetch it all again. */
  private checkFolders(here: Map<string, Found[]>): void {
    const lost = (folder: string, known: number, present: number) => {
      if (known && !present && (known >= MANY || !fs.existsSync(folder)))
        throw new Stop(t("Sync is paused: {folder} cannot be found.", { folder }));
    };
    const known = [...this.store.items].filter(([uid, st]) => st.dir && isMeeting(uid)).map(([uid]) => uid);
    lost(this.d.root(), known.length, known.filter((uid) => here.has(uid)).length);
    const noted = known.flatMap((uid) => here.get(uid) ?? []).filter((f) => f.meta.note);
    lost(this.d.notesDir(), noted.length, noted.filter(hasNote).length);
  }

  private differs(uid: string, found: Found[]): boolean {
    const st = this.store.items.get(uid);
    const f = found[0]!;
    if (!st || !(st.seq || st.frozen || st.deleting)) return hasNote(f) && !f.meta.localOnly;
    if (found.length > 1 || st.deletedAt || st.deleting || st.frozen || st.removed) return true;
    if (!!f.meta.localOnly !== (st.keptBy === this.k.deviceId)) return !f.meta.localOnly || st.seq > 0;
    if (st.keptBy) return st.keptBy !== this.k.deviceId && st.problem !== "kept";
    const { info } = st.parts;
    if (info && info.have < 0) return isNew(info);
    return st.sig !== signature(f) || this.news(st).length > 0;
  }

  private isWanted(st: ItemState): boolean {
    if (st.deleting) return true;
    if (st.keptBy) return st.keptBy !== this.k.deviceId && (!!st.dir || !st.removed);
    // Its title is shown in "Recently deleted".
    if (st.deletedAt) return !st.removed || (!st.purged && !st.createdAt);
    const info = st.parts.info;
    return !!info && (!st.problem || isNew(info));
  }

  // ── contents ──

  private async fetch(refs: { item: string; part: string; revision: number }[]): Promise<void> {
    for (let left = refs; left.length; ) {
      const batch = left.slice(0, FETCH_MAX);
      left = left.slice(FETCH_MAX);
      const r = await this.call((token) => this.d.client.fetchParts(token, batch));
      for (const { i, keyVersion, content } of r.parts) {
        const ref = batch[i]!;
        const key = this.keys.get(String(keyVersion));
        const value = await (key
          ? decodePart(key, { workspaceId: this.k.workspaceId, ...ref }, content).then((x) => parsePart(ref.part, x))
          : Promise.reject(new Error("not encrypted with a key of this account"))
        ).catch((e: Error) => {
          this.d.log(`sync: ${ref.item} ${ref.part} cannot be read: ${e.message.slice(0, 200)}`);
          return e;
        });
        this.ahead.set(this.refKey(ref), value);
      }
      for (const i of r.missing) this.ahead.set(this.refKey(batch[i]!), new Error("lost on the server"));
      if (r.later.length && r.later.length < batch.length) left = [...r.later.map((i) => batch[i]!), ...left];
      else if (r.later.length) throw new NoAnswer("the server sends nothing");
    }
  }

  private refKey = (r: { item: string; part: string; revision: number }) => `${r.item} ${r.part} ${r.revision}`;

  /** New meetings: all their parts in as few requests as possible. */
  private async fetchAhead(group: { uid: string; found: Found[] }[]): Promise<void> {
    if (group.length < 2) return;
    const refs = group.flatMap(({ uid }) => {
      const st = this.store.item(uid);
      if (st.deletedAt || st.keptBy || st.deleting || !st.parts.info) return [];
      return Object.entries(st.parts).flatMap(([part, p]) => (this.isLeftOut(part) ? [] : [{ item: uid, part, revision: p.rev }]));
    });
    await this.fetch(refs);
  }

  /** Into `into`; the ones that cannot be had are named in the answer. */
  private async get(uid: string, names: string[], into: Contents): Promise<Map<string, Error>> {
    const st = this.store.item(uid);
    const refs = names.map((part) => ({ item: uid, part, revision: st.parts[part]!.rev }));
    const need = refs.filter((r) => !this.ahead.has(this.refKey(r)));
    if (need.length) await this.fetch(need);
    const bad = new Map<string, Error>();
    for (const r of refs) {
      const v = this.ahead.get(this.refKey(r));
      if (v === undefined) throw new Later();
      if (v instanceof Error) bad.set(r.part, v);
      else (into as Record<string, unknown>)[r.part] = v;
    }
    return bad;
  }

  // ── the library ──

  /** Each list on its own: one that cannot be read here or there does not hold up the others. */
  private async library(): Promise<void> {
    if (this.store.state!.excluded.includes(LIBRARY)) return;
    const lib = libraryOf(this.d);
    const st = this.store.item(LIBRARY);
    const saved = this.store.base(LIBRARY);
    if (st.frozen && this.canSend && !(await this.sendFrozen(LIBRARY, st, saved)) && this.again) return;

    const problems = new Set<ItemState["problem"]>();
    const names = lib.parts.filter((n) => {
      if (this.isLeftOut(n)) return false;
      const why = lib.broken(n);
      if (why) this.d.log(`sync: ${n}: ${why}`);
      if (why) problems.add("broken");
      return !why;
    });
    const wanted = names.filter((n) => {
      const p = st.parts[n];
      return !!p && (isNew(p) || (p.have > 0 && saved.parts[n] === undefined));
    });
    const got: Contents = {};
    const bad = await this.get(LIBRARY, wanted, got).catch((e) => {
      if (!(e instanceof Later)) throw e;
      this.again = true;
      return null;
    });
    if (!bad) return;
    this.check();
    // Meetings may have to move to another folder: not while they cannot be seen.
    if (Object.keys(got).length) this.checkFolders(findMeetings(this.d.root()));

    // Nothing waits in here: what the user edits meanwhile is in the files before or after it.
    const unsent = new Map<string, LibraryPart>();
    for (const n of names) {
      const p = st.parts[n];
      const e = bad.get(n);
      if (e) p!.have = -p!.rev;
      if (p && p.have < 0 && !isNew(p)) {
        problems.add(e instanceof NewerPartError || (!e && st.problem === "newer") ? "newer" : "unreadable");
        continue;
      }
      if (!p) delete saved.parts[n];
      const base = (saved.parts[n] ?? null) as LibraryPart | null;
      const theirs = ((got as Record<string, unknown>)[n] ?? base) as LibraryPart | null;
      try {
        const r = lib.merge(n, base, theirs);
        if (!r) continue;
        if (r.written) this.d.libraryChanged();
        if (theirs) saved.parts[n] = theirs;
        if (p) p.have = p.rev;
        if (r.send) unsent.set(n, r.merged);
      } catch (e) {
        this.d.log(`sync: ${n}: ${(e as Error).message}`);
        problems.add("broken");
      }
    }
    this.store.saveBase(LIBRARY, saved);
    for (const key of [...this.ahead.keys()]) if (key.startsWith(`${LIBRARY} `)) this.ahead.delete(key);

    st.problem = null;
    if (this.canSend)
      for (const [n, content] of unsent) {
        if (await this.sendPart(LIBRARY, st, saved, n, content)) continue;
        if (this.again || !this.canSend) break;
        problems.add("too-large");
      }
    // The first two are looked at again when the app is started.
    st.problem = (["newer", "unreadable", "too-large", "broken"] as const).find((x) => problems.has(x)) ?? null;
    this.store.saveItem(LIBRARY);
    if (st.problem === "newer") this.problem ??= t("Folders, terms or contacts were changed by a newer version. Update the app to go on.");
    else if (st.problem === "unreadable")
      this.problem ??= t("Some folders, terms or contacts on the server cannot be read. What is on this computer stays.");
    else if (st.problem === "too-large") this.problem ??= t("There are too many terms or contacts to sync.");
    else if (st.problem) this.problem ??= t("A file with folders, terms or contacts on this computer cannot be read, so it is not synced.");
  }

  // ── the API keys ──

  /**
   * A part of the library item, but not a list with a file: no copy of it is written to disk, neither as the base for merging
   * nor while it is sent. So after a lost answer it is not the same write that is sent again; `sending` tells what it was.
   */
  private async apiKeys(): Promise<void> {
    if (this.store.state!.excluded.includes(LIBRARY) || this.isLeftOut(API_KEYS)) return;
    const st = this.store.item(LIBRARY);
    const p = st.parts[API_KEYS];
    const unread = () => (this.problem ??= t("The API keys on the server cannot be read. The ones on this computer stay."));
    if (p && p.have < 0 && !isNew(p)) return void unread();
    if (p && !isNew(p) && !(this.canSend && this.d.apiKeys.changed(this.k))) return;
    const got: Contents = {};
    try {
      const bad = p ? (await this.get(LIBRARY, [API_KEYS], got)).get(API_KEYS) : undefined;
      if (bad) {
        p!.have = -p!.rev;
        this.store.saveItem(LIBRARY);
        return void unread();
      }
    } catch (e) {
      if (!(e instanceof Later)) throw e;
      this.again = true;
      return;
    } finally {
      for (const key of [...this.ahead.keys()]) if (key.startsWith(`${LIBRARY} `)) this.ahead.delete(key);
    }
    this.check();
    const theirs = (got as Record<string, unknown>)[API_KEYS] as KeysPart | undefined;
    let keys: KeysPart["keys"] | null;
    try {
      keys = this.d.apiKeys.merge(this.k, theirs?.keys ?? null);
    } catch (e) {
      this.d.log(`sync: API keys: ${(e as Error).message}`);
      this.problem ??= t("The API keys could not be saved on this computer.");
      return;
    }
    if (p) p.have = p.rev;
    this.store.saveItem(LIBRARY);
    if (!keys || !this.canSend) return;
    this.d.apiKeys.sending(this.k, keys);
    if (await this.sendPart(LIBRARY, st, this.store.base(LIBRARY), API_KEYS, { ...theirs, schema: PART_SCHEMA, keys }))
      this.d.apiKeys.agreed(this.k, keys);
  }

  // ── one meeting ──

  private async one(uid: string, found: Found[]): Promise<void> {
    try {
      // Minutes may have passed since the list was made.
      const now = found.flatMap((f) => findAgain(f) ?? []);
      if (this.inTrash.has(uid) || now.some((f) => this.d.busy(f.meta.id))) return;
      await this.meeting(uid, now);
    } catch (e) {
      if (e instanceof Stop || e instanceof Restart || e instanceof HttpError || e instanceof NoAnswer) throw e;
      if (e instanceof Later) {
        this.again = true;
        return;
      }
      // Its files cannot be read or written: the others go on.
      this.d.log(`sync: ${uid}: ${(e as Error).message}`);
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "ENOSPC") throw new Stop(t("Sync is paused: the disk is full."));
      if (code) this.problem ??= t("Some meetings could not be written on this computer; it is tried again later.");
      else this.setProblem(uid, "broken");
    }
  }

  private setProblem(uid: string, problem: ItemState["problem"]): void {
    const st = this.store.item(uid);
    if (st.problem === problem) return;
    st.problem = problem;
    this.store.saveItem(uid);
    this.d.changed();
  }

  private async meeting(uid: string, found: Found[]): Promise<void> {
    const st = this.store.item(uid);
    let f = found[0] ?? null;
    if (found.length > 1) f = await this.joinCopies(uid, found);

    // The meeting's folder is there but its session.json cannot be read: broken, not gone.
    if (!f && st.dir && fs.existsSync(`${st.dir}/session.json`)) return this.setProblem(uid, "broken");

    if (st.frozen && this.canSend && !(await this.sendFrozen(uid, st, this.store.base(uid)))) return;

    if (f && (await this.keptHere(uid, st, f))) return;
    if (st.keptBy && st.keptBy !== this.k.deviceId) return this.keptElsewhere(uid, st, f);
    if (st.keptBy) {
      // Deleted: a copy another computer still has stays only there, as before.
      st.deleting = false;
      return this.store.saveItem(uid);
    }

    const sig = f ? signature(f) : "";
    // The app was closed before the files were in the Trash.
    const own = st.deleting && !st.removed;
    if (st.deleting && !(await this.sendDeletion(uid, st, f))) return;
    if (st.deletedAt) {
      if (!f) return this.rememberDeleted(uid, st);
      if (st.removed) {
        // Its folder was put back from the Trash.
        if (!this.canSend) return;
        try {
          await this.change(uid, "restore");
        } catch (e) {
          if (!(e instanceof HttpError) || e.status !== 410) throw e;
          st.parts = {}; // sent again as a whole
        }
        st.removed = false;
        this.store.saveItem(uid);
      } else if (own || !(await this.hasUnsent(uid, st, f))) {
        if (await this.toTrash(uid, f, sig)) this.d.log(`sync: ${f.meta.id}: deleted on another computer, moved to the Trash`);
        return;
      } else if (!this.canSend) return;
      else this.d.log(`sync: ${f.meta.id}: deleted on another computer but edited here: it stays`);
    }
    await this.merge(uid, st, f);
  }

  /** "Keep only on this computer" as the user set it here, as the server knows it, and as both last agreed. True = nothing more to do. */
  private async keptHere(uid: string, st: ItemState, f: Found): Promise<boolean> {
    const byMe = st.keptBy === this.k.deviceId;
    if (f.meta.localOnly) {
      if (byMe || !st.seq) {
        if (byMe && !st.kept) this.saveKept(uid, st);
        return true;
      }
      if (st.keptBy) return true;
      if (st.kept) {
        // Confirmed once and not kept any more: "Sync this meeting" was chosen on another computer.
        this.setLocalOnly(f, false);
        st.kept = false;
        this.store.saveItem(uid);
        return false;
      }
      // Edits of other computers that are on the server already come first.
      if (this.news(st).length) await this.merge(uid, st, f, false);
      if (!(await this.tryChange(uid, "keep"))) return true;
      this.saveKept(uid, st);
      this.d.changed();
      return true;
    }
    if (!byMe) return false;
    if (!st.kept) {
      // The local state was lost: the safe side.
      this.setLocalOnly(f, true);
      this.saveKept(uid, st);
      return true;
    }
    if (!this.canSend) return true;
    await this.change(uid, "release");
    st.kept = false;
    st.sig = "";
    this.store.saveItem(uid);
    return false;
  }

  private setLocalOnly(f: Found, on: boolean): void {
    f.meta = updateSession(f.dir, { localOnly: on || undefined });
    this.d.changed();
  }

  private saveKept(uid: string, st: ItemState): void {
    Object.assign(st, { kept: true, parts: {}, sig: "", problem: null, skipped: [] });
    this.store.dropBase(uid);
    this.store.saveItem(uid);
  }

  private async keptElsewhere(uid: string, st: ItemState, f: Found | null): Promise<void> {
    if (!f) {
      Object.assign(st, { removed: true, dir: null });
      this.store.dropBase(uid);
      return this.store.saveItem(uid);
    }
    if (st.problem === "kept") return;
    const sig = signature(f);
    // The recording never goes to the Trash for this: this computer was out of the list when another one was given the choice.
    if (!st.removed && !hasRecording(f) && !(await this.hasUnsent(uid, st, f))) {
      if (await this.toTrash(uid, f, sig)) this.d.log(`sync: ${f.meta.id}: kept only on another computer, moved to the Trash`);
      return;
    }
    this.store.dropBase(uid);
    Object.assign(st, { removed: false, sig: "" }); // once it may be synced again, all of it is sent
    this.setProblem(uid, "kept");
  }

  /** The deletion made here. False = tried again in the next round. */
  private async sendDeletion(uid: string, st: ItemState, f: Found | null): Promise<boolean> {
    const over = () => {
      st.deleting = false;
      this.store.saveItem(uid);
      return true;
    };
    if (f && st.removed) {
      st.removed = false; // put back from the Trash before the server knew
      return over();
    }
    if (!st.seq) {
      if (f) over();
      else this.store.forget(uid); // never sent
      return false;
    }
    if (st.deletedAt || st.keptBy) return over();
    if (this.news(st).some((p) => p.device !== this.k.deviceId)) {
      this.d.log(`sync: ${uid}: deleted here but edited on another computer: it comes back`);
      this.d.notice(t("“{title}” was edited on another computer meanwhile, so it comes back.", { title: st.title }));
      st.removed = false;
      return over();
    }
    if (!(await this.tryChange(uid, "delete"))) return false;
    return over();
  }

  /** False = refused because of a newer edit: the next round has it. */
  private async tryChange(uid: string, op: ItemOp): Promise<boolean> {
    try {
      await this.change(uid, op);
      return true;
    } catch (e) {
      if (!(e instanceof HttpError) || e.status !== 409) throw e;
      this.again = true;
      return false;
    }
  }

  private async rememberDeleted(uid: string, st: ItemState): Promise<void> {
    if (!st.purged && !st.createdAt && st.parts.info) {
      const c: Contents = {};
      await this.get(uid, ["info"], c);
      if (c.info) Object.assign(st, { title: titleOf(c.info) || defaultTitle(c.info.createdAt), createdAt: c.info.createdAt });
      else st.createdAt = st.deletedAt!; // not asked for again
    }
    Object.assign(st, { removed: true, dir: null, problem: null });
    this.store.dropBase(uid);
    this.store.saveItem(uid);
  }

  /** To the Trash, with the recording if it is here. False = it changed or is in use: later. */
  private async toTrash(uid: string, f: Found, sig: string): Promise<boolean> {
    this.check();
    if (this.d.busy(f.meta.id) || signature(f) !== sig) {
      this.again = true;
      return false;
    }
    const st = this.store.item(uid);
    for (const file of filesOf(f)) await this.d.trash(file);
    Object.assign(st, { removed: true, dir: null, sig: "", problem: null, createdAt: st.createdAt || f.meta.createdAt });
    this.store.dropBase(uid);
    this.store.saveItem(uid);
    this.d.changed();
    return true;
  }

  /** Edits here the server does not have. When it cannot be told: yes. */
  private async hasUnsent(uid: string, st: ItemState, f: Found): Promise<boolean> {
    const here = readMeeting(f);
    if (st.sig && st.sig === here.sig && !st.problem) return false;
    let base = this.store.base(uid).parts as Contents;
    if (!base.info) {
      if (!st.parts.info) return true;
      base = {};
      const names = Object.keys(st.parts).filter((n) => !n.startsWith("transcript/") && !this.isLeftOut(n));
      if ((await this.get(uid, names, base)).size) return true;
    }
    const ours = this.contents(here, st, base, (v) => !!base[`summary/${v}`]);
    const merged = mergeMeeting(base, ours, base, "");
    return Object.keys(merged).some((n) => !this.isLeftOut(n) && !same(merged[n as PartName], base[n as PartName]));
  }

  private contents(here: MeetingFiles, st: ItemState, base: Contents, sent: (version: string) => boolean): Contents {
    return withSkipped(toContents(here, { computer: base.info?.computer ?? this.me, sent }), base.info, st.skipped);
  }

  /** `send` false: only takes what is on the server. */
  private async merge(uid: string, st: ItemState, f: Found | null, send = this.canSend): Promise<void> {
    const here = f && readMeeting(f);
    // No notes yet, or a note from before note.json.
    if (here && !here.note && !st.seq) return;
    if (!st.parts.info && !here?.note) return; // its upload is not complete, or there is nothing to send
    const saved = this.store.base(uid);
    const base = (here ? saved.parts : {}) as Contents;

    const known = (n: string) => !!st.parts[n];
    const wanted = (n: string) => {
      const p = st.parts[n];
      return !!p && !this.isLeftOut(n) && (!here || isNew(p) || (!n.startsWith("transcript/") && base[n as PartName] === undefined));
    };
    // The text the user is typing in waits until they leave the box.
    const hold = !!here && this.d.editing() === here.meta.id && wanted("mine");
    // Without the parts left out: those stay as they are here.
    const theirs = Object.fromEntries(Object.entries(base).filter(([n]) => !this.isLeftOut(n))) as Contents;
    const got: string[] = [];
    const bad = new Map<string, Error>();
    const get = async (names: string[]) => {
      const failed = await this.get(uid, names, theirs);
      for (const [n, e] of failed) bad.set(n, e);
      got.push(...names.filter((n) => !failed.has(n)));
    };
    await get(["info", "mine", "voice"].filter((n) => wanted(n) && !(hold && n === "mine")));
    const label = conflictLabel(this.d.computerName);
    const ours = here ? this.contents(here, st, base, (v) => known(`transcript/${v}`)) : {};
    const infoBad = bad.get("info");
    if (infoBad) return this.unreadable(uid, st, infoBad);

    const versions = mergeMeeting({ info: base.info }, { info: ours.info }, { info: theirs.info }, label).info?.versions ?? [];
    const own = here?.note ? summaryVersions(here.note) : [];
    const ownIds = versionIds(own);
    const hasText = (v: string) => !!own[ownIds.indexOf(v)]?.segments;
    await get(
      versions.flatMap(({ id, transcript }) => [
        ...(known(`summary/${id}`) && (wanted(`summary/${id}`) || !ownIds.includes(id)) ? [`summary/${id}`] : []),
        ...(transcript && known(`transcript/${id}`) && !hasText(id) ? [`transcript/${id}`] : []),
      ]),
    );
    const merged = mergeMeeting(base, ours, theirs, label);
    const names = Object.keys(merged) as PartName[];

    // ── here ──
    let at = f;
    let sig = here?.sig ?? "";
    const changed = (n: PartName) => !n.startsWith("transcript/") && !same(merged[n], ours[n]);
    if (!here || names.some(changed) || got.some((n) => n.startsWith("transcript/"))) {
      this.check();
      const mineChanged = !here || (!hold && merged.mine?.text !== here.mine);
      if (st.deleting && !st.removed) return;
      if (f && here && (signature(f) !== here.sig || this.d.busy(here.meta.id) || (mineChanged && this.d.editing() === here.meta.id))) {
        this.again = true;
        return;
      }
      const [root, notesDir] = [this.d.root(), this.d.notesDir()];
      const id = here?.meta.id ?? freeId(root, notesDir, merged.info!.createdAt);
      const built = toFiles(merged, here, { id, uid, device: this.k.deviceId });
      if (!built) return this.unreadable(uid, st, [...bad.values()][0] ?? new Error("no complete version"));
      at = writeMeeting(f, built, { root, notesDir, mineChanged });
      sig = signature(at);
      st.skipped = built.skipped;
      this.d.changed();
    }
    // Both sides have these now.
    for (const n of got) {
      st.parts[n]!.have = st.parts[n]!.rev;
      if (!n.startsWith("transcript/")) saved.parts[n] = theirs[n as PartName];
    }
    // Parts of versions that are no longer listed, or not yet: fetched when they are.
    for (const [n, p] of Object.entries(st.parts))
      if (!(hold && n === "mine") && !this.isLeftOut(n)) p.have = bad.has(n) || (p.have < 0 && !isNew(p)) ? -p.rev : p.rev;
    for (const n of Object.keys(saved.parts)) if (!names.includes(n as PartName)) delete saved.parts[n];
    const info = merged.info as InfoPart;
    const unread = Object.entries(st.parts).some(([n, p]) => p.have < 0 && !this.isLeftOut(n));
    const newer = [...bad.values()].some((e) => e instanceof NewerPartError) || (!bad.size && st.problem === "newer");
    const problem = unread ? (newer ? "newer" : "unreadable") : null;
    if (problem !== st.problem) this.d.changed();
    Object.assign(st, { dir: at!.dir, sig: "", removed: false, problem });
    Object.assign(st, { title: titleOf(info) || defaultTitle(info.createdAt), createdAt: info.createdAt });
    this.store.saveBase(uid, saved);
    this.store.saveItem(uid);

    // ── to the server ──
    const rank = (n: string) => ["transcript", "summary", "voice", "mine", "info"].indexOf(n.split("/")[0]!);
    const unsent = names
      .filter((n) => !(hold && n === "mine") && !this.isLeftOut(n) && (st.parts[n]?.have ?? 0) >= 0)
      .filter((n) => !known(n) || (!n.startsWith("transcript/") && !same(merged[n], saved.parts[n])))
      .sort((a, b) => rank(a) - rank(b));
    if (unsent.length && !send) return;
    for (const n of unsent) {
      if (st.deleting) return;
      if (await this.sendPart(uid, st, saved, n, merged[n])) continue;
      // Not again until it is edited.
      if ((st.problem as string | null) === "too-large") break;
      return;
    }
    if (!hold) st.sig = sig;
    this.store.saveItem(uid);
  }

  /** It is on the server and this app cannot show it: said so, and left alone until it changes or the app is started again. */
  private unreadable(uid: string, st: ItemState, e: Error): void {
    if (st.parts.info) st.parts.info.have = -st.parts.info.rev;
    this.setProblem(uid, e instanceof NewerPartError ? "newer" : "unreadable");
    this.store.saveItem(uid);
  }

  private sendPart(uid: string, st: ItemState, saved: SyncBase, part: string, content: unknown): Promise<boolean> {
    saved.write = {
      part,
      base: st.parts[part]?.rev ?? 0,
      key: Math.max(...Object.keys(this.k.workspaceKeys).map(Number)),
      epoch: this.k.epoch,
      writeId: randomUUID(),
      content,
    };
    this.store.saveBase(uid, saved);
    st.frozen = true;
    this.store.saveItem(uid);
    return this.sendFrozen(uid, st, saved);
  }

  /** Sends the frozen write. After a lost answer the same write is sent again: the server knows it by its id. False = not taken. */
  private async sendFrozen(uid: string, st: ItemState, base: SyncBase): Promise<boolean> {
    const w = base.write;
    const drop = () => {
      base.write = null;
      st.frozen = false;
      this.store.saveBase(uid, base);
      this.store.saveItem(uid);
    };
    // Turned off since it was made (also an earlier try whose answer was lost): not sent. The next round leaves it out.
    const kind = w && syncKindOf(w.part);
    if (kind && !this.d.syncs(kind)) {
      drop();
      this.again = true;
      return false;
    }
    const key = w && this.keys.get(String(w.key));
    if (!w || !key || w.epoch !== this.k.epoch) {
      drop();
      return true;
    }
    const address = { workspaceId: this.k.workspaceId, item: uid, part: w.part, revision: w.base + 1 };
    try {
      const body = await encodePart(key, address, w.content);
      if (body.length > MAX_PART) throw new HttpError(413, `${w.part} is too large`, "too_large");
      const r = await this.call((token) =>
        this.d.client.putPart(
          token,
          { item: uid, part: w.part, base: w.base, epoch: w.epoch, keyVersion: w.key, writeId: w.writeId },
          body,
        ),
      );
      if (!w.part.startsWith("transcript/")) base.parts[w.part] = w.content;
      st.parts[w.part] = { rev: r.revision, seq: r.seq, key: w.key, device: this.k.deviceId, have: r.revision };
      // It brings a deleted meeting back, unless this is the answer to an earlier try and the meeting was deleted after that.
      if (r.seq > st.seq) Object.assign(st, { seq: r.seq, deletedAt: null, purged: false });
      drop();
      return true;
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      if (e.code === "conflict") {
        // Twice for the same revision: the server has no such revision any more.
        const id = this.refKey({ item: uid, part: w.part, revision: w.base });
        if (this.refused.has(id)) delete st.parts[w.part];
        this.refused.add(id);
        this.again = true;
      } else if (e.code === "kept") this.again = true;
      else if (e.code === "too_large") this.setProblem(uid, "too-large");
      else if (e.code === "quota_exceeded") {
        this.canSend = false;
        this.problem = t("Your space on the server is full. New edits are not sent; changes from other computers still arrive.");
      } else if (e.status === 403) {
        this.canSend = false;
        this.problem = t("Your access to this feature has ended. New edits are not sent.");
      } else throw e;
      drop();
      return false;
    }
  }

  // ── two folders of one meeting ──

  /** A copy put back from the Trash after the meeting had come back: the one with the recording stays, with what both have. */
  private async joinCopies(uid: string, found: Found[]): Promise<Found> {
    const st = this.store.item(uid);
    const keep = found.find(hasRecording) ?? found.find((f) => f.dir === st.dir) ?? found[0]!;
    let kept = keep;
    for (const f of found) {
      if (f === keep) continue;
      const [a, b] = [readMeeting(kept), readMeeting(f)];
      const o = { computer: this.me };
      const merged = mergeMeeting(null, toContents(b, o), toContents(a, o), `— ${this.d.computerName} —`);
      // Neither has its note: it is fetched afterwards.
      const built = merged.info?.versions && toFiles(merged, a, { id: a.meta.id, uid, device: this.k.deviceId });
      if (built)
        kept = writeMeeting(kept, built, { root: this.d.root(), notesDir: this.d.notesDir(), mineChanged: merged.mine?.text !== a.mine });
      else writeUserNotes(kept.dir, mergeText(null, b.mine, a.mine, ""));
      if (f.meta.localOnly && !kept.meta.localOnly) this.setLocalOnly(kept, true);
      for (const file of filesOf(f, kept)) await this.d.trash(file);
      this.d.log(`sync: ${f.dir}: a second folder of ${kept.meta.id}, merged and moved to the Trash`);
    }
    kept = renameToId(this.d.root(), kept);
    st.sig = "";
    this.d.changed();
    return kept;
  }
}
