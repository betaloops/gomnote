/**
 * Globals of the renderer scripts (capture.ts, app.ts, prompt.ts). They are plain scripts and cannot
 * import, so the shared types (src/electron/ipc/: views and the IPC contract) are aliased here.
 */

type Track = import("../ipc/views.js").Track;
type SegTrack = import("../ipc/views.js").SegTrack;
type Warn = import("../ipc/views.js").Warn;
type CaptureWarn = import("../ipc/views.js").CaptureWarn;
type Msg = import("../ipc/views.js").Msg;
type MeetingStatus = import("../ipc/views.js").MeetingStatus;
type MeetingItem = import("../ipc/views.js").MeetingItem;
type Seg = import("../ipc/views.js").Seg;
type SpeakerView = import("../ipc/views.js").SpeakerView;
type VoiceItem = import("../ipc/views.js").VoiceItem;
type ContactItem = import("../ipc/views.js").ContactItem;
type TermsView = import("../ipc/views.js").TermsView;
type LiveTermView = import("../ipc/views.js").LiveTermView;
type TranscriptDiff = import("../ipc/views.js").TranscriptDiff;
type SummaryEdit = import("../ipc/views.js").SummaryEdit;
type LineProposal = import("../ipc/views.js").LineProposal;
type MeetingDetail = import("../ipc/views.js").MeetingDetail;
type ProcessingStep = import("../ipc/views.js").ProcessingStep;
type MeetingContext = import("../ipc/views.js").MeetingContextView;
type LangPref = import("../ipc/views.js").LangPref;
type I18nEntry = import("../ipc/views.js").I18nEntry;
type I18n = import("../ipc/views.js").I18n;
type LiveStatus = import("../ipc/views.js").LiveStatus;
type AppState = import("../ipc/views.js").AppState;
type MicAccess = import("../ipc/views.js").MicAccess;
type SystemAudioAccess = import("../ipc/views.js").SystemAudioAccess;
type BrowserAccess = import("../ipc/views.js").BrowserAccess;
type OnboardingInfo = import("../ipc/views.js").OnboardingInfo;
type SetupService = import("../ipc/views.js").SetupService;
type SetupPlan = import("../ipc/views.js").SetupPlan;
type SetupSpeech = import("../ipc/views.js").SetupSpeech;
type SetupChoice = import("../ipc/views.js").SetupChoice;
type ModelsSetup = import("../ipc/views.js").ModelsSetup;
type PromptAction = import("../ipc/views.js").PromptAction;
type PromptView = import("../ipc/views.js").PromptView;
type GeneralSwitch = import("../ipc/views.js").GeneralSwitch;
type MeetingDetectState = import("../ipc/views.js").MeetingDetectState;
type FeatureId = import("../ipc/views.js").FeatureId;
type FeedbackKind = import("../ipc/views.js").FeedbackKind;
type FeatureState = import("../ipc/views.js").FeatureState;
type SyncKind = import("../ipc/views.js").SyncKind;
type SyncView = import("../ipc/views.js").SyncView;
type SyncStatus = import("../ipc/views.js").SyncStatus;
type DeletedMeeting = import("../ipc/views.js").DeletedMeeting;
type SyncEnded = import("../ipc/views.js").SyncEnded;
type SyncMark = import("../ipc/views.js").SyncMark;
type SyncStopped = import("../ipc/views.js").SyncStopped;
type SyncStep = import("../ipc/views.js").SyncStep;
type SyncComputer = import("../ipc/views.js").SyncComputer;
type Folder = import("../ipc/views.js").Folder;
type TemplateItem = import("../ipc/views.js").TemplateItem;
type TemplateDraft = import("../ipc/views.js").TemplateDraft;
type Result = import("../ipc/views.js").Result;
type Nav = import("../ipc/views.js").Nav;
type Provider = import("../ipc/views.js").Provider;
type ApiProviderId = import("../ipc/views.js").ApiProviderId;
type KeyOwner = import("../ipc/views.js").KeyOwner;
type ApiSettings = import("../ipc/views.js").ApiSettings;
type AiSettings = import("../ipc/views.js").AiSettings;
type AsrEngineId = import("../ipc/views.js").AsrEngineId;
type LivePartial = import("../ipc/views.js").LivePartial;
type AsrView = import("../ipc/views.js").AsrView;
type ModelsView = import("../ipc/views.js").ModelsView;
type DownloadSummary = import("../ipc/views.js").DownloadSummary;
type MeetingLanguage = import("../ipc/views.js").MeetingLanguage;
type SummaryLanguage = import("../ipc/views.js").SummaryLanguage;
type ModelNote = import("../ipc/views.js").ModelNote;
type ModelItem = import("../ipc/views.js").ModelItem;
type Bridge = import("../ipc/contract.js").Bridge;

interface Window {
  bridge: Bridge;
  i18n: I18n;
  capture: {
    start(startEpochMs: number): Promise<{ ok: boolean; error?: string }>;
    stop(): Promise<void>;
    probeSystemAudio(): Promise<"granted" | "denied">;
  };
}
