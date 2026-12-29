/**
 * The API keys as sync sees them (docs/design/sync.md "API keys"). The keys stay where they are (secrets.json, one encrypted
 * field each); here is only what both sides had last, as hashes. That is in secrets.json too, so it is lost together with the
 * keys: a file that is gone never looks like keys the user removed.
 */
import { z } from "zod";
import { hashKeys, mergeApiKeys, type ApiKeys } from "../domain/sync/api-keys.js";
import { same } from "../domain/sync/merge.js";
import type { SecretSlot } from "./account.js";
import type { SyncKeys } from "./sync-engine.js";

const hashes = z.record(z.string(), z.string());
const savedSchema = z.object({ account: z.string(), base: hashes.nullable(), sent: hashes.optional() });
type Saved = z.infer<typeof savedSchema>;

export interface SyncedKeysDeps {
  slot: SecretSlot;
  /** Services this app has. */
  known: readonly string[];
  /** Keys saved in the app, and the services whose key is there but cannot be decrypted. */
  read: () => { keys: ApiKeys; unreadable: string[] };
  /** All of them; a service that is missing has none any more. */
  write: (keys: ApiKeys) => void;
  /** Sync is on here, and API keys are part of it. */
  active: () => boolean;
}

type Account = Pick<SyncKeys, "origin" | "userId" | "workspaceId" | "epoch">;
const nameOf = (a: Account) => JSON.stringify([a.origin, a.userId, a.workspaceId, a.epoch]);

export class SyncedKeys {
  constructor(private readonly d: SyncedKeysDeps) {}

  /** There are keys here that would be sent. */
  get isUsed(): boolean {
    return this.d.active() && Object.keys(this.d.read().keys).length > 0;
  }

  private saved(account: string): Saved {
    try {
      const s = savedSchema.parse(JSON.parse(this.d.slot.get() ?? ""));
      if (s.account === account) return s;
    } catch {
      // never synced here, or not readable: as if never
    }
    return { account, base: null };
  }

  private save(s: Saved): void {
    this.d.slot.set(JSON.stringify(s));
  }

  private ours(s: Saved): { ours: ApiKeys; s: Saved } {
    const { keys, unreadable } = this.d.read();
    return { ours: keys, s: { ...s, base: s.base && without(s.base, unreadable) } };
  }

  /** Something here is not as it was when both sides agreed, or it is not known. */
  changed(a: Account): boolean {
    const s = this.saved(nameOf(a));
    const base = s.base && Object.fromEntries(Object.entries(s.base).filter(([id]) => this.d.known.includes(id)));
    return !!s.sent || !same(hashKeys(this.d.read().keys), base);
  }

  /** The keys here and the account's (`theirs`, null = it has none) become the same, here. Null = nothing to send. */
  merge(a: Account, theirs: ApiKeys | null): ApiKeys | null {
    const { ours, s } = this.ours(this.saved(nameOf(a)));
    const merged = theirs ? mergeApiKeys({ base: s.base, sent: s.sent, ours, theirs, known: this.d.known }) : ours;
    const here = Object.fromEntries(Object.entries(merged).filter(([id]) => this.d.known.includes(id)));
    if (!same(here, ours)) this.d.write(here);
    if (theirs) this.agreed(a, theirs);
    return same(merged, theirs ?? {}) ? null : merged;
  }

  /** About to be sent: if the answer gets lost, the server may have it. */
  sending(a: Account, keys: ApiKeys): void {
    this.save({ ...this.saved(nameOf(a)), sent: hashKeys(keys) });
  }

  /** Both sides have these. */
  agreed(a: Account, keys: ApiKeys): void {
    this.save({ account: nameOf(a), base: hashKeys(keys) });
  }

  /**
   * The user removed a key in the app. While it does not sync here it is gone from this computer only: "" is the hash of no key,
   * so when syncing goes on it counts as changed on the account's side and comes back, instead of going away everywhere.
   */
  removed(id: string): void {
    if (this.d.active()) return;
    try {
      const s = savedSchema.parse(JSON.parse(this.d.slot.get() ?? ""));
      this.save({ ...s, base: s.base && { ...s.base, [id]: "" }, sent: s.sent && without(s.sent, [id]) });
    } catch {
      // never synced here
    }
  }
}

const without = (o: ApiKeys, ids: readonly string[]): ApiKeys => Object.fromEntries(Object.entries(o).filter(([id]) => !ids.includes(id)));
