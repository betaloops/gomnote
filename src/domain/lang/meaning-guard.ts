/**
 * Words an LLM correction must not touch: numbers, dates and times, negation. One of them changed turns what was said into
 * something else ("không đồng ý" → "đồng ý", "15 triệu" → "50 triệu") while the sentence stays as long and as similar as
 * before, so the other checks of acceptEdit let it through.
 *
 * The edit is compared word by word. In each changed spot the protected words must be the same, in the same order, before and
 * after. Exceptions, because English terms are misheard as Vietnamese words that are numbers by chance:
 *  - a word that is part of the sound of the term it became ("một đun" → "module", but not "một ri pót" → "report"). Alone
 *    only a date word may ("gửi mai" → "gửi mail"), and never into a Vietnamese word;
 *  - a digit inside a term ("bê tu bê" → "B2B").
 * In doubt the edit is refused: a term left misheard costs less than a wrong number.
 *
 * Nor may a word change only in its diacritics ("bán" → "bàn"): that is another Vietnamese word, and the other checks compare
 * without diacritics (changedMarks).
 */
import { lcsPairs } from "../output/diff.js";
import { levenshtein, norm, stripDiacritics } from "./normalize.js";
import { maybeVietnamese } from "./term-hints.js";

type Kind = "number" | "date" | "negation";
interface Protected {
  kind: Kind;
  /** Words with the same key mean the same ("15" has the key 15, "tư" and "bốn" both 4). */
  key: string;
}

const list = (kind: Kind, words: string): [string, Protected][] =>
  words.split(" ").map((w) => {
    const [word, key] = w.split("=") as [string, string?];
    return [word, { kind, key: key ?? word }];
  });

/** Lower case, with diacritics: without them "năm" and "nam", "hai" and "hại" are the same. */
const VI = new Map<string, Protected>([
  ...list(
    "number",
    "một=1 mốt=1 hai=2 ba=3 bốn=4 tư=4 năm=5 lăm=5 sáu=6 bảy=7 bẩy=7 tám=8 chín=9 mười=10 mươi trăm nghìn ngàn=nghìn triệu tỷ tỉ=tỷ rưỡi nửa %",
  ),
  ...list("date", "giờ phút ngày tuần tháng quý nhật nay mai qua trước sau sáng trưa chiều tối đêm"),
  ...list("negation", "không ko=không hông=không hổng=không chẳng chả=chẳng chưa đừng chớ"),
]);

const EN = new Map<string, Protected>([
  ...list("number", "one=1 two=2 three=3 four=4 five=5 six=6 seven=7 eight=8 nine=9 ten=10 eleven=11 twelve=12"),
  ...list("number", "thirteen=13 fourteen=14 fifteen=15 sixteen=16 seventeen=17 eighteen=18 nineteen=19"),
  ...list("number", "twenty=20 thirty=30 forty=40 fifty=50 sixty=60 seventy=70 eighty=80 ninety=90 hundred thousand million billion"),
  ...list("date", "monday tuesday wednesday thursday friday saturday sunday today tomorrow yesterday"),
  ...list("date", "january february march april june july august september october november december"),
  ...list("negation", "not no never none without cannot"),
]);

const TOKEN = /%|[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;
const tokens = (s: string): string[] => s.normalize("NFC").toLowerCase().match(TOKEN) ?? [];

/** What `word` says that must stay. A word may hold several numbers ("10-15"). */
function protectedIn(word: string): Protected[] {
  const w = VI.get(word) ?? EN.get(word);
  if (w) return [w];
  if (/n['’]t$/.test(word)) return [{ kind: "negation", key: "not" }];
  return (word.match(/\p{N}+/gu) ?? []).map((n) => ({ kind: "number" as const, key: n }));
}

const sound = (words: string[]) => norm(words.join(" ")).replace(/ /g, "");

/** Word `i` of `from` belongs to the sound of the term `to`: without it the spot is less like what it became. */
function partOfSound(from: string[], i: number, kind: Kind, to: string[]): boolean {
  if (!to.length || to.some((w) => /[^\p{ASCII}]/u.test(w)) || (from.length < 2 && kind !== "date")) return false;
  const target = sound(to);
  const rest = from.filter((_, k) => k !== i);
  return levenshtein(sound(from), target) < levenshtein(sound(rest), target);
}

function changedIn(from: string[], to: string[]): Kind | null {
  const before = from.flatMap((w, i) => protectedIn(w).map((p) => ({ ...p, i })));
  const after = to.flatMap((w) => protectedIn(w).map((p) => ({ ...p, inTerm: /\p{N}/u.test(w) && /\p{L}/u.test(w), english: EN.has(w) })));
  const same = (a: { key: string }[], b: { key: string }[]) => a.length === b.length && a.every((x, k) => x.key === b[k]!.key);
  if (same(before, after)) return null;
  const lost = before.filter((p) => !partOfSound(from, p.i, p.kind, to));
  // "oan on oan" → "one on one": an English number or day where no number or date was before is a term.
  const gained = after.filter((p) => !p.inTerm && !(p.english && p.kind !== "negation" && !before.length));
  if (same(lost, gained)) return null;
  return (lost.find((p, k) => p.key !== gained[k]?.key) ?? gained.find((p, k) => p.key !== lost[k]?.key))!.kind;
}

/** The changed spots: word ranges [from, to) of `a` and of `b` between the words both have. */
function* changedSpots(a: string[], b: string[]): Generator<{ a: [number, number]; b: [number, number] }> {
  let i = 0;
  let j = 0;
  for (const [x, y] of [...lcsPairs(a, b), [a.length, b.length] as const]) {
    if (x > i || y > j) yield { a: [i, x], b: [j, y] };
    i = x + 1;
    j = y + 1;
  }
}

/** The kind of protected word the edit changes, or null when it keeps them all. */
export function changedMeaning(original: string, edited: string): Kind | null {
  const a = tokens(original);
  const b = tokens(edited);
  for (const spot of changedSpots(a, b)) {
    const kind = changedIn(a.slice(...spot.a), b.slice(...spot.b));
    if (kind) return kind;
  }
  return null;
}

const TONES = /[\u0300\u0301\u0303\u0309\u0323]/g;
/** The tone mark moved to the end: "hoà" and "hòa" are two spellings of one word. */
const spelling = (word: string): string => {
  const w = word.normalize("NFD");
  return w.replace(TONES, "") + (w.match(TONES) ?? []).join("");
};

/** A word without diacritics that is not Vietnamese: a final p, t, c or ch always carries a tone mark there ("chat", "top"). */
const isForeign = (word: string): boolean => /^\p{ASCII}+$/u.test(word) && (!maybeVietnamese(word) || /(?:[ptc]|ch)$/.test(word));

/** The positions in `words` that belong to one of the terms, said in full. */
function inTerms(words: string[], terms: readonly string[]): Set<number> {
  const at = new Set<number>();
  for (const term of terms) {
    const t = tokens(term);
    if (!t.length) continue;
    for (let i = 0; i + t.length <= words.length; i++) {
      if (t.every((w, k) => words[i + k] === w)) for (let k = 0; k < t.length; k++) at.add(i + k);
    }
  }
  return at;
}

/**
 * The first word the edit changes only in its diacritics, or null. Allowed: into one of the meeting's terms, and into an
 * English word heard with a tone ("chát" → "chat").
 */
export function changedMarks(original: string, edited: string, terms: readonly string[] = []): { from: string; to: string } | null {
  const a = tokens(original);
  const b = tokens(edited);
  const known = inTerms(b, terms);
  for (const spot of changedSpots(a, b)) {
    const from = a.slice(...spot.a);
    const to = b.slice(...spot.b);
    for (const [i, j] of lcsPairs(from.map(stripDiacritics), to.map(stripDiacritics))) {
      const [x, y] = [from[i]!, to[j]!];
      if (spelling(x) !== spelling(y) && !known.has(spot.b[0] + j) && !isForeign(y)) return { from: x, to: y };
    }
  }
  return null;
}
