/** The project's own server (docs/design/pro.md): optional. Signed out, only `sendFeedback` is called, when the user sends some. */
import { APP } from "./app.js";
import type { AsrSegment } from "./asr.js";
import type { UiLang } from "./i18n/translate.js";

/** Settings → Profile. "" = not set. */
export interface Profile {
  name: string;
  about: string;
}

/** The profile is the account's: its name is Google's or Microsoft's at the first sign-in, then whatever the user makes it. */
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
  /** Only after a sign-in that started Pro to try, for an account that never had it. `until`: ISO time. */
  trialStarted?: { days: number; until: string };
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

/**
 * A version of the project's own models, as the server offers it ("max", "fast"). Which model of which company is behind it is the
 * server's business and may change any day: the app shows the name and says that outside services are used, not which.
 */
export interface CloudModel {
  id: string;
  name: string;
}

/** Two kinds of them: for the summary and the proofreading, and for speech recognition. */
export type OwnKind = "text" | "speech";

/** The name while the server has not said it (offline, in the CLI). Any other id: a note made when notes named the model itself. */
export function ownModelName(kind: OwnKind, id: string): string {
  const version = { max: "Max", fast: "Fast" }[id];
  return version ? `${APP.name}${kind === "speech" ? " Voice" : ""} ${version}` : `${APP.name} AI`;
}

/** Address of the app's relay (adapters/cloud/llm-relay.ts), its secret included. Set by the app for its own children only. */
export const RELAY_ENV = `${APP.envPrefix}_LLM_RELAY`;

/** One piece of a meeting, transcribed. `repeatable`: the same audio gives the same text again. */
export interface CloudSpeech {
  segments: AsrSegment[];
  repeatable: boolean;
}

/** The body of a multipart request, with its Content-Type (which names the boundary). */
export interface CloudForm {
  type: string;
  body: Uint8Array;
}

/** What the user writes to us ("Send feedback…"). No account goes with it: `email` is what they typed to get an answer, "" = none. */
export interface Feedback {
  /** The same id again is the same feedback: for when the answer was lost. */
  id: string;
  kind: "bug" | "idea" | "other";
  text: string;
  email: string;
  /** Name and version of the app. */
  app: string;
  os: string;
  /** Of the UI. */
  lang: string;
}
/** Characters; the server refuses more. */
export const FEEDBACK_TEXT_MAX = 4000;

export type ItemOp = "delete" | "restore" | "keep" | "release";

export interface CloudClient {
  /** Page to open in the browser, where the user chooses how to sign in; it ends at `redirectUri` with `state` and a one-time code, or an error. */
  signInUrl(o: { redirectUri: string; challenge: string; state: string; lang: UiLang }): string;
  exchangeCode(code: string, verifier: string): Promise<CloudSession>;
  refresh(refreshToken: string): Promise<CloudSession>;
  signOut(refreshToken: string): Promise<void>;
  /** Needs no account. HttpError 429: too much of it. */
  sendFeedback(f: Feedback): Promise<void>;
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
  /** The recommended one first. */
  llmModels(accessToken: string): Promise<CloudModel[]>;
  /** One request to the project's own LLM (JSON, docs/design/cloud-llm.md); the answer comes as JSON lines (schema/cloud.ts llmLineSchema). */
  completeLlm(accessToken: string, request: string, signal: AbortSignal): Promise<ReadableStream<Uint8Array>>;
  /** The recommended one first; none = the server has no speech recognition (an older one, or no key set). */
  speechModels(accessToken: string): Promise<CloudModel[]>;
  /** A form with one piece of audio, passed on as it is; the answer is CloudSpeech (schema/cloud.ts speechSchema). */
  transcribe(accessToken: string, form: CloudForm, signal: AbortSignal): Promise<unknown>;
}
