/**
 * Encryption of what is synced (docs/design/sync.md "Keys"). WebCrypto only: AES-256-GCM with a random nonce per write,
 * HKDF-SHA-256 for the key made from the recovery code. Data already on the server depends on every constant here: a
 * change needs a new FORMAT, with the old one still readable.
 */
import { randomBytes, webcrypto } from "node:crypto";

const { subtle } = webcrypto;
const FORMAT = 1;
const NONCE = 12;
const KEY = 32;
const TAG = 16;

export const randomKey = (): Uint8Array => new Uint8Array(randomBytes(KEY));

/** What the content is, tied to it: decrypting under another name fails, so the server cannot swap two contents. */
export type Label = readonly (string | number)[];
const labelBytes = (label: Label) => new TextEncoder().encode(JSON.stringify(["gomnote-sync", FORMAT, ...label]));

const aes = (key: Uint8Array, use: "encrypt" | "decrypt") => {
  if (key.length !== KEY) throw new Error("wrong key length");
  return subtle.importKey("raw", key, "AES-GCM", false, [use]);
};

/** → format (1 byte), nonce, encrypted content with its tag. */
export async function seal(key: Uint8Array, content: Uint8Array, label: Label): Promise<Uint8Array> {
  const nonce = new Uint8Array(randomBytes(NONCE));
  const sealed = await subtle.encrypt(
    { name: "AES-GCM", iv: nonce, additionalData: labelBytes(label) },
    await aes(key, "encrypt"),
    content,
  );
  return Buffer.concat([Uint8Array.of(FORMAT), nonce, new Uint8Array(sealed)]);
}

/** Throws when the key, the label or a single bit is not the one it was sealed with. */
export async function open(key: Uint8Array, sealed: Uint8Array, label: Label): Promise<Uint8Array> {
  if (sealed.length < 1 + NONCE + TAG || sealed[0] !== FORMAT) throw new Error("unknown encryption format");
  const iv = sealed.subarray(1, 1 + NONCE);
  const key_ = await aes(key, "decrypt");
  return new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv, additionalData: labelBytes(label) }, key_, sealed.subarray(1 + NONCE)));
}

/** The key that encrypts the account key. The code is random and long, so no slow password hashing is needed. */
export async function keyFromCode(code: Uint8Array, userId: string): Promise<Uint8Array> {
  const from = await subtle.importKey("raw", code, "HKDF", false, ["deriveBits"]);
  const salt = new TextEncoder().encode(userId);
  const info = labelBytes(["recovery-code"]);
  return new Uint8Array(await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, from, KEY * 8));
}

export const toBase64 = (b: Uint8Array): string => Buffer.from(b).toString("base64");
export const fromBase64 = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, "base64"));
