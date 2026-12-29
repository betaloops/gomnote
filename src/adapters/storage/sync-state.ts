/**
 * What this computer knows about the server (docs/design/sync.md "Local state"): `<app home>/sync/<account>/`
 *
 *   state.json          epoch, the last `seq` received, meetings left out
 *   <uid>.json          one meeting: revisions, what its files looked like when they were last the same as on the server
 *   <uid>.base.json     the content both sides had then (the base for merging), and a write without an answer
 *
 * Losing any of it only makes the next sync compare again: a file that is missing or cannot be read is as if it never was.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  API_KEYS,
  baseSchema,
  itemStateSchema,
  syncStateSchema,
  type ItemState,
  type SyncBase,
  type SyncState,
} from "../../core/schema/sync.js";
import { replaceFile } from "./replace.js";

/** Ids come from the server and become file names. */
const ID = /^[A-Za-z0-9_-]{1,64}$/;

function read<T>(file: string, parse: (raw: unknown) => T): T | null {
  try {
    return parse(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    return null;
  }
}

function write(file: string, v: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(v), { mode: 0o600 });
  replaceFile(`${file}.tmp`, file);
}

export class SyncStore {
  state: SyncState | null;
  readonly items = new Map<string, ItemState>();

  constructor(readonly dir: string) {
    this.state = read(path.join(dir, "state.json"), (x) => syncStateSchema.parse(x));
    for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      const uid = /^([^.]+)\.json$/.exec(f)?.[1];
      if (!uid || uid === "state") continue;
      const st = read(path.join(dir, f), (x) => itemStateSchema.parse(x));
      if (st) this.items.set(uid, st);
    }
  }

  static isId = (id: string): boolean => ID.test(id) && id !== "state";

  item(uid: string): ItemState {
    if (!SyncStore.isId(uid)) throw new Error("bad item id");
    let st = this.items.get(uid);
    if (!st) this.items.set(uid, (st = itemStateSchema.parse({})));
    return st;
  }

  saveState(s: SyncState): void {
    this.state = s;
    write(path.join(this.dir, "state.json"), s);
  }

  saveItem(uid: string): void {
    write(path.join(this.dir, `${uid}.json`), this.item(uid));
  }

  forget(uid: string): void {
    this.items.delete(uid);
    this.dropBase(uid);
    fs.rmSync(path.join(this.dir, `${uid}.json`), { force: true });
  }

  base(uid: string): SyncBase {
    return read(path.join(this.dir, `${uid}.base.json`), (x) => baseSchema.parse(x)) ?? { parts: {}, write: null };
  }

  /** Without the API keys: these files are not encrypted. What is known of them is in secrets.json (app/sync-keys.ts). */
  saveBase(uid: string, b: SyncBase): void {
    const { [API_KEYS]: _, ...parts } = b.parts;
    write(path.join(this.dir, `${uid}.base.json`), { parts, write: b.write?.part === API_KEYS ? null : b.write });
  }

  dropBase(uid: string): void {
    fs.rmSync(path.join(this.dir, `${uid}.base.json`), { force: true });
  }

  /**
   * The server starts from nothing (or from a backup): everything is compared again. What the user asked for here and the
   * server has not confirmed stays. The bases go: they may be newer than what the server has now.
   */
  reset(epoch: string): void {
    for (const [uid, st] of this.items) {
      Object.assign(st, {
        seq: 0,
        parts: {},
        deletedAt: null,
        purged: false,
        keptBy: null,
        kept: false,
        sig: "",
        frozen: false,
        problem: null,
      });
      this.dropBase(uid);
      this.saveItem(uid);
    }
    this.saveState({ version: 1, epoch, seq: 0, excluded: this.state?.excluded ?? [], off: false, leftOut: this.state?.leftOut ?? [] });
  }
}

export class SyncStateRepo {
  constructor(private readonly root: string) {}

  open(account: { origin: string; userId: string; workspaceId: string }): SyncStore {
    const name = createHash("sha256")
      .update(JSON.stringify([account.origin, account.userId, account.workspaceId]))
      .digest("hex")
      .slice(0, 16);
    return new SyncStore(path.join(this.root, name));
  }

  /** Of every account that was set up on this computer. */
  all(): SyncStore[] {
    const dirs = fs.existsSync(this.root) ? fs.readdirSync(this.root) : [];
    return dirs.filter((d) => fs.existsSync(path.join(this.root, d, "state.json"))).map((d) => new SyncStore(path.join(this.root, d)));
  }
}
