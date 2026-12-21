/** Search text in the app window (meetings, contacts, terms, transcript): Vietnamese typed without marks finds marked text. */

/** Lower case, no Vietnamese marks: "Thảo Lê" → "thao le", "Đông" → "dong". */
export const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/gi, "d").toLowerCase();

const lower = (s: string) => s.normalize("NFC").toLowerCase();

/**
 * Where `query` occurs in `text`, as [from, to) indexes of `text` itself; case never counts. A query without marks finds any
 * marks ("gap" → gặp, gấp); one typed with marks finds only those: in a long transcript "gặp" must not bring up every "gấp".
 */
export function findAll(text: string, query: string): [from: number, to: number][] {
  const q = lower(query.trim());
  if (!q) return [];
  const norm = fold(q) === q ? fold : lower;
  if (!norm(text).includes(q)) return [];
  // Normalized text and, for each of its characters, where that letter (with its combining marks) starts in `text`.
  let s = "";
  const at: number[] = [];
  for (const m of text.matchAll(/\P{M}\p{M}*|\p{M}+/gu)) {
    const n = norm(m[0]);
    for (let i = 0; i < n.length; i++) at.push(m.index);
    s += n;
  }
  at.push(text.length);
  const out: [number, number][] = [];
  for (let j = s.indexOf(q); j >= 0; j = s.indexOf(q, j + q.length)) out.push([at[j]!, at[j + q.length]!]);
  return out;
}
