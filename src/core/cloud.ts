/** The project's own server (docs/design/pro.md): optional, and nothing here is called while signed out. */
/** Settings → Profile. "" = not set. */
export interface Profile {
  name: string;
  about: string;
}

/** The profile is the account's: its name is Google's at the first sign-in, then whatever the user makes it. */
export interface CloudUser extends Profile {
  id: string;
  email: string;
}

/** Pro features this build can run. One the server names and this build does not know is ignored. */
export const FEATURES = ["sync", "llm"] as const;
export type FeatureId = (typeof FEATURES)[number];
export type FeatureState = "locked" | "expired" | "available";

/** What the account may use: features, never a plan name. `until`: ISO time, null = no end; one that has passed stays listed. */
export interface Entitlements {
  features: { id: string; until: string | null }[];
}

/** What a sign-in or a refresh answers. The refresh token replaces the one before it; the access token lasts an hour. */
export interface CloudSession {
  accessToken: string;
  refreshToken: string;
  user: CloudUser;
  entitlements: Entitlements;
}

/** Sync of the user's private workspace, as the server knows it. Keys and names are encrypted by the app. */
export interface SyncOverview {
  workspaceId: string;
  /** Changes when everything has to be compared again; null = never turned on. */
  epoch: string | null;
  /** null = not turned on (or the synced data was deleted). `code`: the recovery code, encrypted with the account key. */
  keys: { account: string; code: string; workspace: { version: number; wrapped: string }[] } | null;
  devices: { id: string; name: string; lastSeen: string; current: boolean }[];
}

export interface SyncItem {
  id: string;
  seq: number;
  deletedAt: string | null;
  /** Deleted, and its content is gone from the server. */
  purged: boolean;
  /** Computer it is kept on ("Keep only on this computer"). */
  keptBy: string | null;
}

/** What changed after a `seq`. `parts` name the newest revision only; the contents are fetched apart. */
export interface SyncChanges {
  epoch: string;
  /** Older apps must not write; "" = any may. */
  minApp: string;
  items: SyncItem[];
  parts: { item: string; part: string; revision: number; seq: number; keyVersion: number; size: number; device: string }[];
  next: number;
  more: boolean;
}

/** Contents asked for, by their place in the request. */
export interface FetchedParts {
  parts: { i: number; keyVersion: number; content: Uint8Array }[];
  /** They have another revision by now. */
  changed: number[];
  /** Lost on the server. */
  missing: number[];
  /** Did not fit: ask again. */
  later: number[];
}

export interface PartWrite {
  item: string;
  part: string;
  /** Revision it replaces; 0 = none. */
  base: number;
  epoch: string;
  keyVersion: number;
  /** The same id again gives the same answer: for when the answer was lost. */
  writeId: string;
}

/** A model of the project's own LLM, as the server offers it. */
export interface CloudModel {
  id: string;
  name: string;
}

export type ItemOp = "delete" | "restore" | "keep" | "release";

export interface CloudClient {
  /** Page to open in the browser; it ends at `redirectUri` with `state` and a one-time code, or an error. */
  signInUrl(o: { redirectUri: string; challenge: string; state: string }): string;
  exchangeCode(code: string, verifier: string): Promise<CloudSession>;
  refresh(refreshToken: string): Promise<CloudSession>;
  signOut(refreshToken: string): Promise<void>;
  /** Changes only the fields given. */
  updateProfile(accessToken: string, p: Partial<Profile>): Promise<CloudUser>;
  syncOverview(accessToken: string): Promise<SyncOverview>;
  /** Only when there are none yet: HttpError `already_set_up` otherwise. */
  setSyncKeys(accessToken: string, keys: { account: string; code: string; workspace: string }): Promise<SyncOverview>;
  /** A new recovery code. `was`: the encrypted account key it replaces; HttpError `conflict` when that is another one by now. */
  changeSyncCode(accessToken: string, keys: { account: string; code: string; was: string }): Promise<void>;
  /** Registers the computer of this session, or renames it. */
  saveDevice(accessToken: string, d: { id: string; name: string }): Promise<void>;
  /** Out of the list: it gets and sends nothing any more. Another computer is signed out, this one is not. */
  removeDevice(accessToken: string, id: string): Promise<void>;
  /** Deletes all synced content, the keys and the list of computers from the server, if `epoch` is still the current one. */
  wipeSync(accessToken: string, epoch: string): Promise<void>;
  syncChanges(accessToken: string, after: number): Promise<SyncChanges>;
  /** 40 at most. */
  fetchParts(accessToken: string, parts: { item: string; part: string; revision: number }[]): Promise<FetchedParts>;
  /** HttpError `conflict`: there is a newer revision. */
  putPart(accessToken: string, w: PartWrite, content: Uint8Array): Promise<{ revision: number; seq: number }>;
  /** `seen`: the latest `seq` of the meeting known here; `conflict` when it was changed since. null = the server never had it. */
  changeItem(accessToken: string, o: { item: string; op: ItemOp; epoch: string; seen: number }): Promise<SyncItem | null>;
  /** The default one first. */
  llmModels(accessToken: string): Promise<CloudModel[]>;
  /** One request to the project's own LLM (JSON, docs/design/cloud-llm.md); the answer comes as JSON lines (schema/cloud.ts llmLineSchema). */
  completeLlm(accessToken: string, request: string, signal: AbortSignal): Promise<ReadableStream<Uint8Array>>;
}
