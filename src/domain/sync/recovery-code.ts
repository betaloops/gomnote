/**
 * The recovery code (docs/design/sync.md "Keys"): 128 random bits and a 12-bit checksum, as 28 characters in groups of 4.
 * The checksum finds every wrong character and every two swapped neighbours, before anything is asked of the server.
 */

/** Crockford's base 32: no I, L, O or U. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CHARS = 28;
export const CODE_BYTES = 16;

/** CRC-12 (polynomial 0x80F). */
function checksum(bytes: Uint8Array): number {
  let crc = 0;
  for (const b of bytes) {
    crc ^= b << 4;
    for (let i = 0; i < 8; i++) crc = crc & 0x800 ? ((crc << 1) ^ 0x80f) & 0xfff : crc << 1;
  }
  return crc;
}

export function formatCode(bytes: Uint8Array): string {
  if (bytes.length !== CODE_BYTES) throw new Error(`a recovery code has ${CODE_BYTES} bytes`);
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  n = (n << 12n) | BigInt(checksum(bytes));
  let s = "";
  for (let i = CHARS - 1; i >= 0; i--) s += ALPHABET[Number((n >> BigInt(i * 5)) & 31n)];
  return s.match(/.{4}/g)!.join("-");
}

/** What the user typed or pasted: spaces, dashes and case do not matter, look-alikes are read as meant. null = a typing mistake. */
export function parseCode(text: string): Uint8Array | null {
  const s = text
    .toUpperCase()
    .replace(/[\s\p{Pd}]/gu, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
  if (s.length !== CHARS) return null;
  let n = 0n;
  for (const c of s) {
    const v = ALPHABET.indexOf(c);
    if (v < 0) return null;
    n = (n << 5n) | BigInt(v);
  }
  const bytes = new Uint8Array(CODE_BYTES);
  for (let i = 0; i < CODE_BYTES; i++) bytes[i] = Number((n >> BigInt(12 + 8 * (CODE_BYTES - 1 - i))) & 255n);
  return checksum(bytes) === Number(n & 0xfffn) ? bytes : null;
}
