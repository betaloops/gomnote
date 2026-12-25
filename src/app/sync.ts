/**
 * Sync between the user's computers (docs/design/sync.md): the keys and the list of computers. The first computer makes a
 * recovery code and the keys, the next ones get them with the code. Sending and receiving meetings: sync-engine.ts.
 * Keys and code stay in secrets.json (encrypted by the system): never in the log or the CLI; the renderer gets the code
 * only to show it.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { CloudClient, SyncOverview } from "../core/cloud.js";
import { HttpError } from "../core/errors.js";
import { t } from "../core/i18n/index.js";
import { cloudService } from "../domain/sync/cloud-folder.js";
import { CODE_BYTES, formatCode, parseCode } from "../domain/sync/recovery-code.js";
import { fromBase64, keyFromCode, open, randomKey, seal, toBase64 } from "../adapters/cloud/crypto.js";
import type { SyncComputer, SyncEnded, SyncStep, SyncStopped, SyncView } from "../electron/ipc/views.js";
import type { AccountService, SecretSlot } from "./account.js";
import type { SyncKeys } from "./sync-engine.js";

/** How often a computer that is set up asks whether its keys still hold. */
export const CHECK_EVERY_MS = 10 * 60_000;

interface Saved extends SyncKeys {
  code: string;
  accountKey: string;
}

/**
 * What is kept of an account on this computer. Without `ended` all of it is there and sync is on. The keys stay after "off", so
 * that turning it on again needs no code; otherwise they are worthless or not this computer's any more.
 *
 * `deviceId` always stays: meetings kept only here, and those recorded here, are known by it. It is with the keys, not beside
 * them: an app home copied to another computer cannot be decrypted there, so that computer gets its own id.
 */
type Here = Pick<Saved, "origin" | "userId" | "deviceId"> &
  Partial<Saved> & {
    ended?: SyncEnded;
    /** Turned off, and the server does not know yet: it is still in the list. */
    listed?: boolean;
    /** The notice that sync stopped for this reason needs no showing (any more). */
    seen?: SyncStopped;
  };

/** A code shown to the user, used only once they have saved it. Encrypted once: sent again after a lost answer, it is the same. */
interface Draft {
  userId: string;
  code: string;
  account: string;
  sealedCode: string;
  /** For a first computer; null = a new code for the keys there are, encrypted as `was` on the server. */
  workspace: string | null;
  was: string;
}

export interface SyncDeps {
  account: Pick<AccountService, "userId" | "lapsed" | "features" | "call">;
  client: CloudClient;
  origin: string;
  slot: SecretSlot;
  computerName: string;
  /** Where notes and recordings are, for the warning about iCloud Drive and the like. */
  folders: () => string[];
  /** The account the user was asked about already. */
  asked: { read(): string | undefined; write(userId: string): void };
  /** The session ended while sync was on: kept apart from the keys, which cannot be read while signed out. */
  lapsed: { read(): boolean; write(v: boolean): void };
  /** Sync is about to end here; `keys` is still the account's. `wiped`: what the server had is gone. */
  leaving: (wiped: boolean) => void;
  onChange: (v: KeysView) => void;
  log: (m: string) => void;
}

/** The keys' part of what the window shows. */
export type KeysView = Omit<SyncView, "status" | "kinds">;

const accountLabel = (userId: string) => ["account-key", userId] as const;
const workspaceLabel = (ws: string, version: number) => ["workspace-key", ws, version] as const;
const codeLabel = (userId: string) => ["recovery-code", userId] as const;
const deviceLabel = (userId: string, id: string) => ["device-name", userId, id] as const;
const bytes = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array) => new TextDecoder().decode(b);

export class SyncService {
  private draft: Draft | null = null;
  private askedNow: string | null = null;
  private lock: Promise<unknown> = Promise.resolve();
  private queued: Promise<void> | null = null;
  private checkedAt = 0;
  private lastUser: string | null = null;
  private lapsed: boolean;
  /** The server's last answer: who is in the list, and is there anything. null = not asked yet. */
  private server: { devices: string[]; data: boolean } | null = null;
  private cached: Here | null | undefined;

  constructor(private readonly d: SyncDeps) {
    this.lapsed = d.lapsed.read();
  }

  /** For sending and receiving; null = not on here, or signed out. */
  get keys(): SyncKeys | null {
    return this.saved();
  }

  /** Is that computer still in the account's list? null = not known yet. */
  hasDevice(id: string): boolean | null {
    return this.server?.devices.includes(id) ?? null;
  }

  get view(): KeysView {
    const user = this.d.account.userId;
    const here = this.here();
    const on = !!this.saved();
    const ask = !!user && !here && this.d.account.features.sync === "available" && this.askedNow !== user && this.d.asked.read() !== user;
    const server = user ? this.server : null;
    return {
      state: on ? "on" : "off",
      ended: here?.ended ?? null,
      stopped: this.stopped(here),
      data: server?.data ?? on,
      computers: server?.devices.length ?? null,
      ask,
    };
  }

  /** Only what the user did not do on this computer, and can do something about here. */
  private stopped(h: Here | null): SyncStopped | null {
    if (!this.d.account.userId) return this.lapsed ? "signed-out" : null;
    const feature = this.d.account.features.sync;
    const why =
      h && !h.ended && feature === "expired" ? "expired" : h?.ended && h.ended !== "off" && feature === "available" ? h.ended : null;
    return why === h?.seen ? null : why;
  }

  /** The notice that sync has stopped was closed: not shown again for the same reason. */
  dismiss(): void {
    const h = this.here();
    const why = this.stopped(h);
    if (why === "signed-out") this.setLapsed(false);
    else if (h && why) this.write({ ...h, seen: why });
    this.changed();
  }

  private setLapsed(v: boolean): void {
    if (this.lapsed === v) return;
    this.lapsed = v;
    this.d.lapsed.write(v);
  }

  /** The question after signing in was shown: once per account, whatever the answer. */
  asked(): void {
    const user = this.d.account.userId;
    if (!user) return;
    this.askedNow = user;
    this.d.asked.write(user);
    this.changed();
  }

  // ── turning it on ──

  /**
   * Sends nothing yet: a new code to save when the account has no keys, else the code is asked for. Not after it was only
   * turned off here: then the keys are still here.
   */
  start(): Promise<SyncStep> {
    return this.step(async (userId) => {
      const o = await this.overview();
      if (!o.keys) return this.newCode(userId, o);
      const h = this.here();
      const keys = h?.accountKey ? await this.workspaceKeys(fromBase64(h.accountKey), o) : null;
      if (!keys) return { step: "enter-code" };
      await this.save(await this.withCode({ ...(h as Saved), epoch: o.epoch!, workspaceKeys: keys }, o));
      return this.done();
    });
  }

  /** The user has saved the code: it goes to the server, encrypted, with the keys of a first computer. */
  confirm(): Promise<SyncStep> {
    return this.step(async (userId) => {
      const d = this.draft;
      if (!d || d.userId !== userId) throw new Error("no code to confirm");
      const { account, workspace, sealedCode: code } = d;
      if (!workspace) return this.replaceCode(d);
      let o: SyncOverview;
      try {
        o = await this.d.account.call((token) => this.d.client.setSyncKeys(token, { account, code, workspace }));
      } catch (e) {
        if (!(e instanceof HttpError) || e.code !== "already_set_up") throw e;
        // Another computer was first, or this one was and the answer got lost: then the code opens what is there.
        o = await this.overview();
        if (!(await this.unlock(userId, d.code, o))) {
          this.draft = null;
          return { step: "enter-code", error: t("Another computer has just turned sync on. Enter the code it showed.") };
        }
        return this.done();
      }
      this.note(o);
      if (!(await this.unlock(userId, d.code, o))) throw new Error("the server did not keep the keys");
      return this.done();
    });
  }

  /** The code of a computer that is already set up. */
  enter(typed: string): Promise<SyncStep> {
    return this.step(async (userId) => {
      const code = parseCode(typed);
      if (!code) return { step: "enter-code", error: t("There is a typing mistake in the code. Check it and try again.") };
      const o = await this.overview();
      if (!o.keys) return this.newCode(userId, o); // started over or deleted meanwhile
      if (await this.unlock(userId, formatCode(code), o)) return this.done();
      return { step: "enter-code", error: t("This is not the recovery code of this account. It may have been changed.") };
    });
  }

  /** The code is lost: everything on the server goes, then a new code as on a first computer. Nothing on computers changes. */
  startOver(): Promise<SyncStep> {
    return this.step(async (userId) => {
      const o = await this.wipe();
      if (o.keys) return { step: "enter-code", error: t("Another computer has just turned sync on. Enter the code it showed.") };
      return this.newCode(userId, o);
    });
  }

  /** The dialog was closed: a code that was not confirmed is worth nothing. */
  cancel(): void {
    this.draft = null;
  }

  // ── the code ──

  /** The code to show, copy or save: this computer's, or the new one being confirmed. */
  code(): string | null {
    return this.draft?.code ?? this.saved()?.code ?? null;
  }

  /** A new code to save; the one there is counts until this one is confirmed. */
  changeCode(): Promise<SyncStep> {
    return this.step(async () => {
      const o = await this.checkNow();
      const s = this.saved();
      if (!o || !s) return { step: "failed", error: t("Sync is off on this computer.") };
      return this.makeDraft(s.userId, fromBase64(s.accountKey), { workspace: null, was: o.keys!.account });
    });
  }

  private async replaceCode(d: Draft): Promise<SyncStep> {
    if (!this.saved()) throw new Error("sync is off here");
    try {
      await this.d.account.call((token) => this.d.client.changeSyncCode(token, { account: d.account, code: d.sealedCode, was: d.was }));
    } catch (e) {
      if (!(e instanceof HttpError) || e.status !== 409) throw e;
      this.draft = null;
      await this.checkNow();
      const code = this.saved()?.code;
      if (!code) return { step: "failed", error: t("Sync is off on this computer.") };
      return { step: "show", code, error: t("The code has just been changed on another computer. This is the one that counts.") };
    }
    this.draft = null;
    const s = this.saved();
    if (s) this.write({ ...s, code: d.code });
    this.d.log("sync: new recovery code");
    return { step: "done" };
  }

  // ── computers ──

  /** Everything that syncs, this computer first. None: sync has ended here meanwhile. */
  async computers(): Promise<{ computers: SyncComputer[]; error: string | null }> {
    let computers: SyncComputer[] = [];
    const error = await this.attempt(async () => {
      const o = await this.checkNow();
      const s = this.saved();
      if (!o || !s) return;
      const key = fromBase64(s.accountKey);
      const list = await Promise.all(
        o.devices.map(async ({ id, name, lastSeen }) => ({
          id,
          name: await open(key, fromBase64(name), deviceLabel(s.userId, id)).then(text, () => null),
          lastSeen,
          current: id === s.deviceId,
        })),
      );
      computers = list.sort((a, b) => Number(b.current) - Number(a.current) || b.lastSeen.localeCompare(a.lastSeen));
    });
    return { computers, error };
  }

  /** Another computer: it is signed out and can no longer sync; what it has stays on it. Null = done, else what went wrong. */
  remove(id: string): Promise<string | null> {
    return this.attempt(async () => {
      if (id === this.here()?.deviceId) throw new Error("this computer is turned off, not removed");
      await this.d.account.call((token) => this.d.client.removeDevice(token, id));
      this.d.log("sync: a computer was removed from the list");
      await this.overview();
    });
  }

  /** On this computer, at once, whatever the server says. Everything here and there stays. */
  async turnOff(): Promise<void> {
    if (!this.saved()) return;
    this.end("off");
    this.d.log("sync: turned off on this computer");
    this.changed();
    await this.check(); // out of the list
  }

  /** Everything on the server goes, for all computers; what is on them stays. Null = done, else what went wrong. */
  deleteAll(): Promise<string | null> {
    return this.attempt(async () => {
      if ((await this.wipe()).keys) throw new Error("another computer has just turned sync on again");
    });
  }

  private async wipe(): Promise<SyncOverview> {
    let o = await this.overview();
    if (o.keys && o.epoch) {
      const { epoch } = o;
      await this.d.account.call((token) => this.d.client.wipeSync(token, epoch));
      this.d.log("sync: the synced data was deleted from the server");
      this.end("deleted", true);
      o = await this.overview();
    } else this.end("deleted", true);
    return o;
  }

  // ── later on ──

  /** The account signed in or out, or was synced: check now and then that the keys still hold. */
  accountChanged(): void {
    const user = this.d.account.userId;
    if (user !== this.lastUser) {
      // Signed out by the server. `cached`: the keys as they were read while signed in.
      const was = this.cached?.userId === this.lastUser && !this.cached?.ended;
      if (user || (this.lastUser && was && this.d.account.lapsed)) this.setLapsed(!user);
      this.lastUser = user;
      this.draft = null;
      this.checkedAt = 0;
      this.server = null;
    }
    // Renewed: should it end again, that is said again.
    const h = this.here();
    if (h?.seen === "expired" && this.d.account.features.sync === "available") this.write({ ...h, seen: undefined });
    this.changed();
    if (user && Date.now() - this.checkedAt >= CHECK_EVERY_MS) void this.check();
  }

  /**
   * Never throws, and changes nothing unless the server clearly answered. A computer that is not set up asks once after
   * signing in or starting: is there something to delete?
   */
  check(): Promise<void> {
    this.checkedAt = Date.now();
    this.queued ??= this.serial(async () => {
      this.queued = null;
      try {
        await this.checkNow();
      } catch (e) {
        this.d.log(`sync: check failed: ${(e as Error).message}`);
      } finally {
        this.changed();
      }
    });
    return this.queued;
  }

  /** Answers what the server has, if the keys here are the ones for it. null = sync is off here. */
  private async checkNow(): Promise<SyncOverview | null> {
    const h = this.here();
    if (h?.ended === "off" && h.listed) {
      await this.d.account.call((token) => this.d.client.removeDevice(token, h.deviceId));
      if (this.here()?.ended === "off") this.write({ ...h, listed: false });
      this.server = null;
    }
    const saved = this.saved();
    if (!saved && (this.server || this.d.account.features.sync === "locked")) return null;
    const o = await this.overview();
    // Signed out, or turned off, while the server answered.
    if (!saved || this.saved()?.accountKey !== saved.accountKey) return null;
    if (!o.keys) {
      this.end("deleted");
      this.d.log("sync: the synced data was deleted from another computer; off here too");
      return null;
    }
    const keys = o.epoch === saved.epoch ? saved.workspaceKeys : await this.workspaceKeys(fromBase64(saved.accountKey), o);
    if (!keys) {
      this.end("restarted");
      this.d.log("sync: started over on another computer; its code is needed");
      return null;
    }
    const me = o.devices.find((x) => x.id === saved.deviceId);
    if (!me) {
      // Nothing is saved before the server has this computer in its list, so it was there.
      this.end("removed");
      this.d.log("sync: this computer was removed from the list; the code is needed");
      return null;
    }
    const s = await this.withCode({ ...saved, epoch: o.epoch!, workspaceKeys: keys }, o);
    const name = await open(fromBase64(s.accountKey), fromBase64(me.name), deviceLabel(s.userId, s.deviceId)).then(text, () => null);
    if (!me.current || name !== this.d.computerName) await this.register(s);
    if (this.saved()?.accountKey !== s.accountKey) return null; // turned off meanwhile
    if (s.epoch !== saved.epoch || s.code !== saved.code) this.write(s);
    return o;
  }

  /** One at a time: a check must not register a computer that is being turned off, nor take one out that is being turned on. */
  private serial<T>(run: () => Promise<T>): Promise<T> {
    const r = this.lock.then(run);
    this.lock = r.catch(() => {});
    return r;
  }

  /** One step of the dialog: what fails is said in it. */
  private async step(run: (userId: string) => Promise<SyncStep>): Promise<SyncStep> {
    let r: SyncStep | null = null;
    const error = await this.attempt(async (userId) => {
      r = await run(userId);
    });
    return error === null ? r! : { step: "failed", error };
  }

  /** What the user asked for. Null = done, else what to tell them. */
  private attempt(run: (userId: string) => Promise<void>): Promise<string | null> {
    return this.serial(async () => {
      const user = this.d.account.userId;
      try {
        if (!user) throw new HttpError(401, "signed out");
        await run(user);
        if (this.d.account.userId !== user) throw new HttpError(401, "signed out meanwhile");
        return null;
      } catch (e) {
        this.d.log(`sync: ${(e as Error).message}`);
        const status = e instanceof HttpError ? e.status : 0;
        return status === 401
          ? t("Your session has ended. Sign in again.")
          : status === 403
            ? t("Your account cannot use this feature now.")
            : t("Could not reach the server. Try again later.");
      }
    }).finally(() => this.changed());
  }

  private newCode(userId: string, o: SyncOverview): Promise<SyncStep> {
    return this.makeDraft(userId, randomKey(), { workspaceId: o.workspaceId });
  }

  private async makeDraft(
    userId: string,
    accountKey: Uint8Array,
    o: { workspaceId: string } | { workspace: null; was: string },
  ): Promise<SyncStep> {
    const raw = new Uint8Array(randomBytes(CODE_BYTES));
    const code = formatCode(raw);
    this.draft = {
      userId,
      code,
      account: toBase64(await seal(await keyFromCode(raw, userId), accountKey, accountLabel(userId))),
      sealedCode: toBase64(await seal(accountKey, bytes(code), codeLabel(userId))),
      ...("was" in o ? o : { workspace: toBase64(await seal(accountKey, randomKey(), workspaceLabel(o.workspaceId, 1))), was: "" }),
    };
    const replaces = "was" in o;
    const cloudFolder = replaces ? null : (this.d.folders().map(cloudService).find(Boolean) ?? null);
    return { step: "new-code", code, cloudFolder, replaces };
  }

  private done(): SyncStep {
    this.draft = null;
    this.asked();
    this.d.log("sync: this computer is set up");
    return { step: "done" };
  }

  private async overview(): Promise<SyncOverview> {
    const user = this.d.account.userId;
    const o = await this.d.account.call((token) => this.d.client.syncOverview(token));
    if (this.d.account.userId === user) this.note(o);
    return o;
  }

  private note(o: SyncOverview): void {
    this.server = { devices: o.devices.map((x) => x.id), data: !!o.keys };
  }

  /** Opens the keys with the code and saves them here. False = another code's keys. */
  private async unlock(userId: string, code: string, o: SyncOverview): Promise<boolean> {
    if (!o.keys || !o.epoch) return false;
    const key = await keyFromCode(parseCode(code)!, userId);
    const accountKey = await open(key, fromBase64(o.keys.account), accountLabel(userId)).catch(() => null);
    const keys = accountKey && (await this.workspaceKeys(accountKey, o));
    if (!keys) return false;
    await this.save({
      origin: this.d.origin,
      userId,
      workspaceId: o.workspaceId,
      epoch: o.epoch,
      deviceId: this.here()?.deviceId ?? randomUUID(),
      code,
      accountKey: toBase64(accountKey),
      workspaceKeys: keys,
    });
    return true;
  }

  /** null = this account key does not open them. */
  private async workspaceKeys(accountKey: Uint8Array, o: SyncOverview): Promise<Record<string, string> | null> {
    try {
      const all = await Promise.all(
        o.keys!.workspace.map(async (k) => [
          k.version,
          toBase64(await open(accountKey, fromBase64(k.wrapped), workspaceLabel(o.workspaceId, k.version))),
        ]),
      );
      return Object.fromEntries(all) as Record<string, string>;
    } catch {
      return null;
    }
  }

  /** With the code that counts now: it may have been changed on another computer. */
  private async withCode(s: Saved, o: SyncOverview): Promise<Saved> {
    const code = await open(fromBase64(s.accountKey), fromBase64(o.keys!.code), codeLabel(s.userId)).then(text, () => null);
    return code && parseCode(code) ? { ...s, code } : s;
  }

  /** Registers this computer, then keeps the keys: nothing is saved that the server does not know of. */
  private async save({ ended: _, listed: __, seen: ___, ...s }: Saved & Partial<Here>): Promise<void> {
    await this.register(s);
    if (this.d.account.userId === s.userId) this.write(s);
  }

  private async register(s: Saved): Promise<void> {
    const name = await seal(fromBase64(s.accountKey), bytes(this.d.computerName), deviceLabel(s.userId, s.deviceId));
    await this.d.account.call((token) => this.d.client.saveDevice(token, { id: s.deviceId, name: toBase64(name) }));
    if (this.server && !this.server.devices.includes(s.deviceId)) this.server.devices.push(s.deviceId);
  }

  /** Sync ends here. Files stay; so does what is known about the server, for turning it on again. `asked`: by the user, here. */
  private end(why: SyncEnded, asked = false): void {
    const h = this.here();
    if (!h) return;
    if (this.saved()) this.d.leaving(why === "deleted" || why === "restarted");
    const { origin, userId, deviceId } = h;
    this.draft = null;
    this.write(
      why === "off" ? { ...h, ended: why, listed: true } : { origin, userId, deviceId, ended: why, seen: asked ? why : undefined },
    );
  }

  /** What is kept of this account. Another account's is left alone until this one sets up sync here. */
  private here(): Here | null {
    if (!this.d.account.userId) return null; // also before the system can decrypt, at launch
    // Decrypted once: this is asked for every meeting shown.
    if (this.cached === undefined) {
      try {
        this.cached = JSON.parse(this.d.slot.get() ?? "null") as Here | null;
      } catch {
        this.cached = null;
      }
    }
    const h = this.cached;
    return h && h.origin === this.d.origin && h.userId === this.d.account.userId && h.deviceId ? h : null;
  }

  private saved(): Saved | null {
    const h = this.here();
    return h && !h.ended && h.accountKey && h.workspaceKeys ? (h as Saved) : null;
  }

  private write(h: Here): void {
    this.d.slot.set(JSON.stringify(h));
    this.cached = h;
  }

  private changed(): void {
    this.d.onChange(this.view);
  }
}
