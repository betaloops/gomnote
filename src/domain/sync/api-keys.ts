/**
 * Two computers changed the API keys (docs/design/sync.md "API keys"). Pure. What both sides had last is known only as hashes:
 * a copy of the keys themselves is never kept.
 */
import crypto from "node:crypto";

/** Service (`anthropic`, `soniox`…) → its key, or the hash of it. */
export type ApiKeys = Record<string, string>;

const hashOf = (key: string | undefined) => key && crypto.createHash("sha256").update(key).digest("hex");
export const hashKeys = (keys: ApiKeys): ApiKeys => Object.fromEntries(Object.entries(keys).map(([id, k]) => [id, hashOf(k)!]));

export interface KeyMerge {
  /** Hashes of what both sides had last; null = never agreed: the account's key wins, and nothing is removed. */
  base: ApiKeys | null;
  /** Hashes of what was sent without an answer: what the server has may be this. */
  sent?: ApiKeys;
  ours: ApiKeys;
  theirs: ApiKeys;
  /** Services this app has. Keys of others are passed on as they are. */
  known: readonly string[];
}

export function mergeApiKeys({ base, sent, ours, theirs, known }: KeyMerge): ApiKeys {
  const out: ApiKeys = {};
  for (const id of new Set([...Object.keys(theirs), ...Object.keys(ours)])) {
    const [o, t] = [ours[id], theirs[id]];
    const was = t !== undefined && hashOf(t) === sent?.[id] ? hashOf(t) : base?.[id];
    let key: string | undefined;
    if (!known.includes(id)) key = t;
    else if (!base && was === undefined) key = t ?? o;
    else if (hashOf(o) === was) key = t;
    // Removed on one side, replaced by another key on the other: the new key stays.
    else key = o ?? (hashOf(t) === was ? undefined : t);
    if (key !== undefined) out[id] = key;
  }
  return out;
}
