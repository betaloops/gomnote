/**
 * Run-time validation of the IPC contract's arguments (contract.ts): one schema per call. Pure (no
 * Electron), so it is tested; ipc/main.ts runs it before every handler.
 */
import { z } from "zod";
import { FEATURES } from "../../core/cloud.js";
import { SYNC_KINDS } from "../../core/schema/sync.js";
import type { IpcMethod, IpcMethods } from "./contract.js";

const str = z.string().max(1_000_000);
const id = z.string().min(1).max(200);
const index = z.number().int().nonnegative();
const api = z.enum(["anthropic", "openai"]);
const keyOwner = z.union([api, z.literal("soniox")]);
const none = z.tuple([]);
const sub = z.boolean().optional();

/** Argument schemas; their output type must be exactly the contract's arguments (checked below). */
export const IPC_ARGS = {
  getState: none,
  getLive: none,
  getPartials: none,
  start: z.tuple([z.object({ title: str, folder: z.string().nullable() })]),
  stop: none,
  continueRecording: z.tuple([id]),
  listMeetings: none,
  getMeeting: z.tuple([id]),
  process: z.tuple([id, z.string().max(64).optional()]),
  resummarize: z.tuple([id, z.string().max(64).optional()]),
  rename: z.tuple([id, str]),
  saveNotes: z.tuple([id, str, str]),
  notesFocus: z.tuple([id.nullable()]),
  chooseAbout: z.tuple([id, z.number().int().min(-1).max(10)]),
  trash: z.tuple([id]),
  setLocalOnly: z.tuple([id, z.boolean()]),
  setSharedMic: z.tuple([id, z.boolean()]),
  deletedMeetings: none,
  restoreMeeting: z.tuple([id]),
  syncOthers: none,
  setFolder: z.tuple([id, z.string().nullable()]),
  setTemplate: z.tuple([id, z.string().max(64).nullable()]),
  openNote: z.tuple([id]),
  reveal: z.tuple([id]),
  openLog: z.tuple([id]),
  nameSpeaker: z.tuple([id, id, str]),
  setTodo: z.tuple([id, index, z.boolean(), str]),
  editSummary: z.tuple([
    id,
    z.discriminatedUnion("op", [
      z.object({ op: z.literal("text"), line: index, was: str, text: str, sub }),
      z.object({ op: z.literal("heading"), line: index, was: str, text: str }),
      z.object({ op: z.literal("delete"), line: index, was: str }),
      z.object({ op: z.literal("below"), line: index, was: str, text: str, sub }),
      z.object({ op: z.literal("convert"), line: index, was: str }),
      z.object({
        op: z.literal("move"),
        line: index,
        was: str,
        to: z.object({ line: index, was: str, side: z.enum(["before", "after"]) }),
      }),
      z.object({ op: z.literal("todo"), text: str, sub }),
    ]),
  ]),
  undoSummary: z.tuple([id]),
  askLine: z.tuple([id, z.object({ line: index, was: str }), z.enum(["check", "shorten"])]),
  cancelAskLine: none,
  selectSummary: z.tuple([id, index]),
  compare: z.tuple([id, index]),
  speakerClip: z.tuple([id, id]),
  exportAudio: z.tuple([id]),
  exportPdf: z.tuple([id, z.object({ summary: z.boolean(), transcript: z.boolean(), notes: z.boolean() })]),
  createFolder: z.tuple([str]),
  renameFolder: z.tuple([id, str]),
  setFolderTemplate: z.tuple([id, z.string().max(64).nullable()]),
  deleteFolder: z.tuple([id]),
  dismissTemplateSuggest: z.tuple([id]),
  getTemplate: z.tuple([id, z.boolean().optional()]),
  saveTemplate: z.tuple([
    z.object({
      id: z.string().max(64).nullable(),
      name: z.string().max(1000),
      hint: z.string().max(2000),
      sections: z.array(z.object({ heading: z.string().max(1000), guide: z.string().max(4000), each: z.boolean() })).max(50),
      rules: z.string().max(20_000),
      other: z.boolean(),
    }),
  ]),
  deleteTemplate: z.tuple([id]),
  listVoices: none,
  deleteVoice: z.tuple([id]),
  listContacts: none,
  contactClip: z.tuple([id]),
  editContact: z.tuple([id, z.object({ name: z.string().max(200).optional(), title: z.string().max(200).optional() })]),
  getTerms: none,
  addTerm: z.tuple([str]),
  removeTerm: z.tuple([str]),
  acceptTerm: z.tuple([id, str]),
  dismissTerm: z.tuple([id, str]),
  useLiveTerm: z.tuple([id]),
  dismissLiveTerm: z.tuple([id]),
  rejectLiveTerm: z.tuple([id]),
  laterLiveTerm: z.tuple([id]),
  confirmTermVariant: z.tuple([id, str, str]),
  unignoreTerm: z.tuple([str]),
  copy: z.tuple([str]),
  getSettings: none,
  setProvider: z.tuple([z.enum(["auto", "anthropic", "openai", "local", "claude-code", "cloud", "custom"])]),
  setCloudModel: z.tuple([z.enum(["text", "speech"]), str]),
  setClaudeCodeModel: z.tuple([str]),
  connectCustom: z.tuple([z.enum(["text", "speech"]), z.strictObject({ baseUrl: str, key: str })]),
  setCustomModel: z.tuple([z.enum(["text", "speech"]), str]),
  customModels: z.tuple([z.enum(["text", "speech"])]),
  removeCustom: z.tuple([z.enum(["text", "speech"])]),
  openClaudeCodeSetup: none,
  setKey: z.tuple([api, str.nullable()]),
  testKey: z.tuple([api]),
  connectKey: z.tuple([keyOwner, str]),
  pasteKey: z.tuple([keyOwner]),
  openKeySite: z.tuple([keyOwner]),
  setModel: z.tuple([api, str]),
  setAsrEngine: z.tuple([z.enum(["whisper-local", "soniox", "hosted", "openai-compatible"])]),
  setMeetingLanguage: z.tuple([z.enum(["vi", "en"])]),
  setSummaryLanguage: z.tuple([z.enum(["auto", "vi", "en"])]),
  setProfileName: z.tuple([str]),
  setProfileAbout: z.tuple([str]),
  setMeetingDetect: z.tuple([z.boolean()]),
  setGeneral: z.tuple([z.enum(["login", "updateInstall", "updateRestart", "dock", "menuBar"]), z.boolean()]),
  setLanguage: z.tuple([z.enum(["vi", "en", "system"])]),
  setTheme: z.tuple([z.enum(["system", "light", "dark"])]),
  setSonioxKey: z.tuple([str.nullable()]),
  testSonioxKey: none,
  listModels: none,
  downloadModel: z.tuple([id]),
  cancelDownload: z.tuple([id]),
  deleteModel: z.tuple([id]),
  selectModel: z.tuple([z.enum(["whisper", "llm"]), id]),
  revealModels: none,
  ensureModels: none,
  setUpModels: z.tuple([
    z
      .strictObject({
        speech: z.enum(["whisper-local", "hosted", "soniox"]),
        text: z.enum(["all", "speech", "cloud", "claude-code", "anthropic", "openai"]),
      })
      .nullable(),
    z.boolean(),
  ]),
  promptAnswer: z.tuple([z.enum(["record", "dismiss", "stop", "continue"])]),
  promptSize: z.tuple([z.number().int().positive().max(2000), z.number().int().positive().max(600)]),
  onboardingInfo: none,
  askMic: none,
  openPrivacy: z.tuple([z.enum(["mic", "audio", "automation"])]),
  probeSystemAudio: none,
  askBrowsers: none,
  finishOnboarding: none,
  openUpdate: none,
  installUpdate: none,
  dismissUpdate: none,
  signIn: none,
  cancelSignIn: none,
  greeted: none,
  signOut: none,
  openUpgrade: z.tuple([z.enum(FEATURES).nullable()]),
  openPrivacyPage: none,
  sendFeedback: z.tuple([z.strictObject({ kind: z.enum(["bug", "idea", "other"]), text: str, email: z.string().max(1000) })]),
  syncAsked: none,
  syncDismiss: none,
  setSyncKind: z.tuple([z.enum(SYNC_KINDS), z.boolean()]),
  syncStart: none,
  syncConfirm: none,
  syncEnter: z.tuple([z.string().max(200)]),
  syncStartOver: none,
  syncCancel: none,
  syncCode: z.tuple([z.boolean()]),
  syncChangeCode: none,
  syncComputers: none,
  syncRemove: z.tuple([z.string().max(64), z.string().max(300)]),
  syncTurnOff: none,
  syncDeleteAll: none,
  saveSyncCode: none,
} satisfies Record<IpcMethod, z.ZodType>;

// Compile-time: each schema yields exactly the contract's argument tuple.
type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type ArgsMatch = { [K in IpcMethod]: Same<z.output<(typeof IPC_ARGS)[K]>, IpcMethods[K]["args"]> };
const _argsMatch: { [K in IpcMethod]: true } = {} as ArgsMatch;
void _argsMatch;

/** Validate the raw arguments of a call; throws "bad arguments for <method>: <field>: <problem>". */
export function parseArgs<K extends IpcMethod>(method: K, raw: unknown[]): IpcMethods[K]["args"] {
  const r = IPC_ARGS[method].safeParse(raw);
  if (!r.success) {
    const i = r.error.issues[0]!;
    throw new Error(`bad arguments for ${method}: ${i.path.join(".") || "(args)"}: ${i.message}`);
  }
  return r.data as IpcMethods[K]["args"];
}
