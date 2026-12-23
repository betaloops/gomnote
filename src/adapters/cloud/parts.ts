/** One part as it is stored on the server: JSON → gzip → encrypted (docs/design/sync.md "Objects", "Keys"). */
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import { open, seal } from "./crypto.js";

const zip = promisify(gzip);
const unzip = promisify<Uint8Array, { maxOutputLength: number }, Buffer>(gunzip);
/** 10 MB at most arrive; text does not shrink more than this. */
const MAX_JSON = 300 * 1024 * 1024;

export interface PartAddress {
  workspaceId: string;
  item: string;
  part: string;
  revision: number;
}
const label = (a: PartAddress) => ["part", a.workspaceId, a.item, a.part, a.revision] as const;

export const encodePart = async (key: Uint8Array, a: PartAddress, content: unknown): Promise<Uint8Array> =>
  seal(key, await zip(JSON.stringify(content)), label(a));

/** Throws when it is not exactly what was sent as this part and revision. */
export const decodePart = async (key: Uint8Array, a: PartAddress, sealed: Uint8Array): Promise<unknown> =>
  JSON.parse((await unzip(await open(key, sealed, label(a)), { maxOutputLength: MAX_JSON })).toString("utf8")) as unknown;
