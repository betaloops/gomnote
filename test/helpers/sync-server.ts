/** The server's side of sync in memory, with the same answers as gomnote-cloud (src/sync/store.ts there). Can fail in every way. */
import type { CloudClient, ItemOp, PartWrite, SyncItem } from "../../src/core/cloud.js";
import { HttpError } from "../../src/core/errors.js";

type Row = { revision: number; seq: number; keyVersion: number; device: string; writeId: string; content: Uint8Array };

export const refuse = (status: number, code: string) => new HttpError(status, code, code);
export const offline = () => {
  throw new TypeError("fetch failed");
};

export class SyncServer {
  epoch = "e1";
  seq = 0;
  minApp = "";
  items = new Map<string, SyncItem>();
  parts = new Map<string, Map<string, Row>>();
  calls: string[] = [];
  page = 500;
  maxAnswer = 10 * 1024 * 1024;
  full = false;
  /** Runs before (`done` false) and after the server did what was asked: throw = the caller gets no (or this) answer. */
  fault: ((call: string, done: boolean, device: string) => void) | null = null;

  private async do<T>(call: string, device: string, run: () => T): Promise<T> {
    // A few turns, so that calls made at once get mixed up.
    for (let i = this.calls.length % 4; i >= 0; i--) await Promise.resolve();
    this.calls.push(`${device}: ${call}`);
    this.fault?.(call, false, device);
    const r = run();
    this.fault?.(call, true, device);
    return structuredClone(r);
  }

  /** The access token is the computer's id here. */
  client: Pick<CloudClient, "syncChanges" | "fetchParts" | "putPart" | "changeItem"> = {
    syncChanges: (dev, after) =>
      this.do("changes", dev, () => {
        const items = [...this.items.values()]
          .filter((i) => i.seq > after)
          .sort((a, b) => a.seq - b.seq)
          .slice(0, this.page);
        const parts = [...this.parts]
          .flatMap(([item, m]) => [...m].map(([part, { content, writeId: _, ...p }]) => ({ item, part, size: content.length, ...p })))
          .filter((p) => p.seq > after)
          .sort((a, b) => a.seq - b.seq)
          .slice(0, this.page);
        const end = Math.min(...[items, parts].map((l) => (l.length === this.page ? l[l.length - 1]!.seq : Number.POSITIVE_INFINITY)));
        const more = Number.isFinite(end);
        return {
          epoch: this.epoch,
          minApp: this.minApp,
          items: items.filter((x) => x.seq <= end),
          parts: parts.filter((x) => x.seq <= end),
          next: more ? end : this.seq,
          more,
        };
      }),
    fetchParts: (dev, refs) =>
      this.do(`fetch ${refs.length}`, dev, () => {
        const out = {
          parts: [] as { i: number; keyVersion: number; content: Uint8Array }[],
          changed: [] as number[],
          missing: [] as number[],
          later: [] as number[],
        };
        let total = 0;
        refs.forEach((r, i) => {
          const p = this.parts.get(r.item)?.get(r.part);
          if (!p || p.revision !== r.revision) out.changed.push(i);
          else if (!p.content.length) out.missing.push(i);
          else if (out.parts.length && total + p.content.length > this.maxAnswer) out.later.push(i);
          else {
            out.parts.push({ i, keyVersion: p.keyVersion, content: p.content });
            total += p.content.length;
          }
        });
        return out;
      }),
    putPart: (dev, w, content) => this.do(`put ${w.part}`, dev, () => this.put(dev, w, content)),
    changeItem: (dev, o) => this.do(o.op, dev, () => this.change(dev, o)),
  };

  private put(device: string, w: PartWrite, content: Uint8Array) {
    const old = this.parts.get(w.item)?.get(w.part);
    if (w.epoch !== this.epoch) throw refuse(409, "epoch_changed");
    if (old?.writeId === w.writeId) return { revision: old.revision, seq: old.seq };
    if (this.items.get(w.item)?.keptBy) throw refuse(409, "kept");
    if ((old?.revision ?? 0) !== w.base) throw refuse(409, "conflict");
    if (this.full) throw refuse(429, "quota_exceeded");
    const seq = ++this.seq;
    const item = this.items.get(w.item);
    if (!item || item.deletedAt) this.items.set(w.item, { id: w.item, seq, deletedAt: null, purged: false, keptBy: null });
    if (!this.parts.has(w.item)) this.parts.set(w.item, new Map());
    this.parts.get(w.item)!.set(w.part, { revision: w.base + 1, seq, keyVersion: w.keyVersion, device, writeId: w.writeId, content });
    return { revision: w.base + 1, seq };
  }

  private change(device: string, o: { item: string; op: ItemOp; epoch: string; seen: number }): SyncItem | null {
    const row = this.items.get(o.item);
    const last = Math.max(0, ...[...(this.parts.get(o.item)?.values() ?? [])].map((p) => p.seq));
    if (o.epoch !== this.epoch) throw refuse(409, "epoch_changed");
    if (!row) return null;
    if (o.op === "release") {
      if (!row.keptBy) return row;
    } else if (row.keptBy) {
      if (o.op === "keep" && row.keptBy === device) return row;
      throw refuse(409, "kept");
    } else if (o.op === "restore") {
      if (!row.deletedAt) return row;
      if (row.purged) throw refuse(410, "gone");
    } else {
      if (o.op === "delete" && row.deletedAt) return row;
      if (last > o.seen) throw refuse(409, "conflict");
    }
    const next: SyncItem = { ...row, seq: ++this.seq };
    if (o.op === "delete") next.deletedAt = new Date().toISOString();
    if (o.op === "restore") next.deletedAt = null;
    if (o.op === "release") next.keptBy = null;
    if (o.op === "keep") {
      Object.assign(next, { deletedAt: null, purged: false, keptBy: device });
      this.parts.delete(o.item);
    }
    this.items.set(o.item, next);
    return next;
  }

  /** The nightly job, 30 days later. */
  purge(): void {
    for (const [id, i] of this.items) {
      if (!i.deletedAt) continue;
      this.items.set(id, { ...i, purged: true });
      this.parts.delete(id);
    }
  }

  /** "Start over" on another computer (the keys are the test's business). */
  wipe(epoch: string): void {
    this.epoch = epoch;
    this.seq++;
    this.items.clear();
    this.parts.clear();
  }

  /** Everything the server ever sees, as text. */
  dump(): string {
    return JSON.stringify([...this.parts].map(([i, m]) => [i, [...m].map(([n, p]) => [n, Buffer.from(p.content).toString("latin1")])]));
  }
}
