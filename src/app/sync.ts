/**
 * Sync between the user's computers (docs/design/sync.md): turning it on, i.e. the keys. The first computer makes a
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
import type { SyncStep, SyncView } from "../electron/ipc/views.js";
import type { AccountService, SecretSlot } from "./account.js";
import type { SyncKeys } from "./sync-engine.js";

/** How often a computer that is set up asks whether its keys still hold. */
export const CHECK_EVERY_MS = 10 * 60_000;

/**
 * `deviceId` is kept with the keys, not beside them: an app home copied to another computer cannot be decrypted there, so
 * that computer gets its own id.
 */
interface Saved extends SyncKeys {
  code: string;
  accountKey: string;
}

/** Made on the first computer, shown to the user, and used only once they have saved the code. */
interface Draft {
  userId: string;
  workspaceId: string;
  code: string;
  accountKey: Uint8Array;
  workspaceKey: Uint8Array;
}

export interface SyncDeps {
  account: Pick<AccountService, "userId" | "features" | "call">;
  client: CloudClient;
  origin: string;
  slot: SecretSlot;
  computerName: string;
  /** Where notes and recordings are, for the warning about iCloud Drive and the like. */
  folders: () => string[];
  /** The account the user was asked about already. */
  asked: { read(): string | undefined; write(userId: string): void };
  onChange: (v: KeysView) => void;
  log: (m: string) => void;
}

/** The keys' part of what the window shows. */
export type KeysView = Omit<SyncView, "status">;

const accountLabel = (userId: string) => ["account-key", userId] as const;
const workspaceLabel = (ws: string, version: number) => ["workspace-key", ws, version] as const;

export class SyncService {
  private draft: Draft | null = null;
  /** Someone started over on another computer: the keys here open nothing any more. */
  private stale = false;
  private askedNow: string | null = null;
  private checking = false;
  private checkedAt = 0;
  private lastUser: string | null = null;
  private devices: string[] | null = null;
  private cached: Saved | null | undefined;

  constructor(private readonly d: SyncDeps) {}

  /** For sending and receiving; null = not on here, or signed out. */
  get keys(): SyncKeys | null {
    return this.saved();
  }

  /** Is that computer still in the account's list? null = not known yet. */
  hasDevice(id: string): boolean | null {
    return this.devices?.includes(id) ?? null;
  }

  get view(): KeysView {
    const user = this.d.account.userId;
    const on = !!this.saved();
    const ask =
      !!user &&
      !on &&
      !this.stale &&
      this.d.account.features.sync === "available" &&
      this.askedNow !== user &&
      this.d.asked.read() !== user;
    return { state: on ? "on" : this.stale ? "needs-code" : "off", ask };
  }

  /** The question after signing in was shown: once per account, whatever the answer. */
  asked(): void {
    const user = this.d.account.userId;
    if (!user) return;
    this.askedNow = user;
    this.d.asked.write(user);
    this.changed();
  }

  /** Sends nothing yet: a new code to save when the account has no keys, else the code is asked for. */
  start(): Promise<SyncStep> {
    return this.step(async (userId) => {
      const o = await this.overview();
      return o.keys ? { step: "enter-code" } : this.newCode(userId, o);
    });
  }

  /** The user has saved the code: the keys go to the server, encrypted. */
  confirm(): Promise<SyncStep> {
    return this.step(async (userId) => {
      const d = this.draft;
      if (!d || d.userId !== userId) throw new Error("no code to confirm");
      const code = parseCode(d.code)!;
      const account = await seal(await keyFromCode(code, userId), d.accountKey, accountLabel(userId));
      const workspace = await seal(d.accountKey, d.workspaceKey, workspaceLabel(d.workspaceId, 1));
      let o: SyncOverview;
      try {
        o = await this.d.account.call((token) =>
          this.d.client.setSyncKeys(token, { account: toBase64(account), workspace: toBase64(workspace) }),
        );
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
      if (!(await this.unlock(userId, d.code, o))) throw new Error("the server did not keep the keys");
      return this.done();
    });
  }

  /** The code of a computer that is already set up. */
  enter(text: string): Promise<SyncStep> {
    return this.step(async (userId) => {
      const code = parseCode(text);
      if (!code) return { step: "enter-code", error: t("There is a typing mistake in the code. Check it and try again.") };
      const o = await this.overview();
      if (!o.keys) return this.newCode(userId, o); // started over or deleted meanwhile
      if (await this.unlock(userId, formatCode(code), o)) return this.done();
      return { step: "enter-code", error: t("This is not the recovery code of this account.") };
    });
  }

  /** The code is lost: everything on the server goes, then a new code as on a first computer. Nothing on computers changes. */
  startOver(): Promise<SyncStep> {
    return this.step(async (userId) => {
      let o = await this.overview();
      if (o.keys && o.epoch) {
        const { epoch } = o;
        await this.d.account.call((token) => this.d.client.wipeSync(token, epoch));
        this.d.log("sync: synced data deleted from the server, starting over");
        o = await this.overview();
        if (o.keys) return { step: "enter-code", error: t("Another computer has just turned sync on. Enter the code it showed.") };
      }
      if (this.saved()) this.write(null);
      return this.newCode(userId, o);
    });
  }

  /** The dialog was closed: a code that was not confirmed is worth nothing. */
  cancel(): void {
    this.draft = null;
  }

  /** The code to show, copy or save: this computer's, or the new one being confirmed. */
  code(): string | null {
    return this.draft?.code ?? this.saved()?.code ?? null;
  }

  /** The account signed in or out, or was synced: check now and then that the keys still hold. */
  accountChanged(): void {
    const user = this.d.account.userId;
    if (user !== this.lastUser) {
      this.lastUser = user;
      this.stale = false;
      this.draft = null;
      this.checkedAt = 0;
      this.devices = null;
    }
    this.changed();
    if (Date.now() - this.checkedAt >= CHECK_EVERY_MS) void this.check();
  }

  /** Never throws, and changes nothing unless the server clearly answered. A computer that is not set up asks nothing. */
  async check(): Promise<void> {
    const saved = this.saved();
    if (!saved || this.checking) return;
    this.checking = true;
    this.checkedAt = Date.now();
    try {
      const o = await this.overview();
      // Signed out, or set up anew, while the server answered.
      if (this.saved()?.accountKey !== saved.accountKey) return;
      if (!o.keys) {
        this.write(null);
        this.d.log("sync: the synced data was deleted from another computer; off here too");
      } else if (o.epoch !== saved.epoch || !o.devices.some((x) => x.current && x.id === saved.deviceId)) {
        const keys = await this.workspaceKeys(fromBase64(saved.accountKey), o);
        if (keys) await this.save({ ...saved, epoch: o.epoch!, workspaceKeys: keys });
        else {
          this.write(null);
          this.stale = true;
          this.d.log("sync: started over on another computer; its code is needed");
        }
      }
    } catch (e) {
      this.d.log(`sync: check failed: ${(e as Error).message}`);
    } finally {
      this.checking = false;
      this.changed();
    }
  }

  /** One step of the dialog: what fails is said in it. */
  private async step(run: (userId: string) => Promise<SyncStep>): Promise<SyncStep> {
    const user = this.d.account.userId;
    try {
      if (!user) throw new HttpError(401, "signed out");
      const r = await run(user);
      if (this.d.account.userId !== user) throw new HttpError(401, "signed out meanwhile");
      return r;
    } catch (e) {
      this.d.log(`sync: ${(e as Error).message}`);
      const status = e instanceof HttpError ? e.status : 0;
      return {
        step: "failed",
        error:
          status === 401
            ? t("Your session has ended. Sign in again.")
            : status === 403
              ? t("Your account cannot use this feature now.")
              : t("Could not reach the server. Nothing has changed; try again later."),
      };
    } finally {
      this.changed();
    }
  }

  private newCode(userId: string, o: SyncOverview): SyncStep {
    const code = formatCode(new Uint8Array(randomBytes(CODE_BYTES)));
    this.draft = { userId, workspaceId: o.workspaceId, code, accountKey: randomKey(), workspaceKey: randomKey() };
    return { step: "new-code", code, cloudFolder: this.d.folders().map(cloudService).find(Boolean) ?? null };
  }

  private done(): SyncStep {
    this.draft = null;
    this.stale = false;
    this.asked();
    this.d.log("sync: this computer is set up");
    return { step: "done" };
  }

  private async overview(): Promise<SyncOverview> {
    const o = await this.d.account.call((token) => this.d.client.syncOverview(token));
    this.devices = o.devices.map((x) => x.id);
    return o;
  }

  /** Opens the keys with the code and saves them here. False = another code's keys. */
  private async unlock(userId: string, code: string, o: SyncOverview): Promise<boolean> {
    if (!o.keys || !o.epoch) return false;
    const key = await keyFromCode(parseCode(code)!, userId);
    const accountKey = await open(key, fromBase64(o.keys.account), accountLabel(userId)).catch(() => null);
    const keys = accountKey && (await this.workspaceKeys(accountKey, o));
    if (!keys) return false;
    const old = this.saved();
    await this.save({
      origin: this.d.origin,
      userId,
      workspaceId: o.workspaceId,
      epoch: o.epoch,
      deviceId: old?.deviceId ?? randomUUID(),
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

  /** Registers this computer, then keeps the keys: nothing is saved that the server does not know of. */
  private async save(s: Saved): Promise<void> {
    const name = await seal(fromBase64(s.accountKey), new TextEncoder().encode(this.d.computerName), ["device-name", s.userId, s.deviceId]);
    await this.d.account.call((token) => this.d.client.saveDevice(token, { id: s.deviceId, name: toBase64(name) }));
    if (this.d.account.userId === s.userId) this.write(s);
  }

  /** This account's keys on this computer. Another account's are left alone until that one sets up sync here. */
  private saved(): Saved | null {
    if (!this.d.account.userId) return null; // also before the system can decrypt, at launch
    // Decrypted once: this is asked for every meeting shown.
    if (this.cached === undefined) {
      try {
        this.cached = JSON.parse(this.d.slot.get() ?? "null") as Saved | null;
      } catch {
        this.cached = null;
      }
    }
    const s = this.cached;
    return s && s.origin === this.d.origin && s.userId === this.d.account.userId && s.accountKey && s.workspaceKeys ? s : null;
  }

  private write(s: Saved | null): void {
    this.d.slot.set(s && JSON.stringify(s));
    this.cached = s;
  }

  private changed(): void {
    this.d.onChange(this.view);
  }
}
