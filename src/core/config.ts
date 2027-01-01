/**
 * Runtime configuration. Defaults here; overridden by an optional JSON file
 * (--config) and then by CLI flags. Everything a Pro build changes (model
 * paths, lexicon path) is data, not code.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { INSTALLED, appSupportDir, env, exe } from "./app.js";
import type { AsrEngineId, MeetingLanguage } from "./asr.js";
import type { SummaryLanguage } from "./llm.js";
import { ConfigSchema, fixConfigFile } from "./schema/config.js";
import { parseWith, readJsonFile } from "./schema/data-file.js";
import { DataFileError } from "./errors.js";

export interface Config {
  paths: {
    /** Downloaded models (whisper ggml, silero onnx). */
    modelsDir: string;
    /** whisper-server binary built by scripts/setup-native.mjs (`npm run setup:whisper`). */
    whisperServer: string;
    llamaServer: string;
    /** Glossary files, loaded in order; later entries override earlier ones by term. */
    glossaryFiles: string[];
    /** Terms copied once into the user's glossary when it does not exist yet (first app start). */
    glossaryStarter: string;
    /** Phonetic lexicon (tầng 3) files, loaded in order, merged by term. */
    lexiconFiles: string[];
    /** Where .md notes are written. */
    outputDir: string;
    /** Dataset logging root (local only, never uploaded). */
    datasetDir: string;
    /** Recorder session folders (me.opus / them.opus / session.json). */
    recordingsDir: string;
    /** Machine-wide runtime state: the model RAM lock (adapters/models/ram.ts). */
    runDir: string;
    /** Named voices (domain/speaker/voices.ts): embeddings + names, 0600. */
    voicesFile: string;
    /** tools/mic-watch binary (meeting detection): which processes use the microphone. */
    micWatch: string;
  };
  /**
   * Voice identification on multi-speaker tracks ("them", "mixed"): cluster speaker
   * embeddings, name clusters from voices.json, ask the user to name new voices.
   */
  /** The sound of the speakers taken out of the mic, after the meeting (adapters/echo/cancel.ts). */
  echo: {
    enabled: boolean;
    /** The delay counts as found when its peak stands this far over the rest; unrelated tracks reach 4–5. */
    minPeak: number;
    /**
     * Echo is removed when it is this much (dB) louder than the mic's own noise. Not a fixed level: in a quiet room
     * Silero hears speech however faint, under the noise it does not. Headphones leak a little too, and cleaning has
     * a price: time, a second pass of speech recognition on the mic, now and then a short sound of the user.
     */
    aboveNoiseDb: number;
    /** Where cancelling took away this much (dB), only echo was there: silence. */
    cutDb: number;
  };
  speakers: {
    enabled: boolean;
    /** Registry id of the embedding model (kind "speaker"). */
    model: string;
    windowSec: number;
    hopSec: number;
    /**
     * Stop merging clusters below this centroid cosine. At 0.6 two
     * similar voices (centroids 0.63 apart) become one cluster (and that cluster gets saved as one
     * voice); 0.65 splits them and other meetings barely change, from 0.7 on it shreds.
     */
    clusterThreshold: number;
    /** A known voice matches at or above this cosine. */
    matchThreshold: number;
    /** Clusters with less speech are folded into the nearest one (laughs, cross-talk windows). */
    minSpeakerSec: number;
    /**
     * Cutting a segment at a speaker change: parts shorter than this (s) or with fewer words
     * join a neighbour. The ~1 s parts at a segment's
     * start are wrong or unclear (first words get an early time), hence one full window.
     */
    splitMinSec: number;
    splitMinWords: number;
    /**
     * Tentative names while recording (adapters/speaker/live.ts): each live segment of the "them" track is
     * compared with the saved voices on its own (no clustering). Only voices.json is read, never
     * written. Strict on purpose (0.62 + margin 0.15): a wrong name
     * must be rare, also for a voice not in the store; 0.6 + 0.1 pulled those in. Segments with
     * two people mostly score low and stay "Họ".
     */
    live: {
      enabled: boolean;
      /** Best voice must reach this cosine… */
      threshold: number;
      /** …and beat the second best by this much. */
      margin: number;
      /** Less VAD speech than this in the segment: no name. */
      minSpeechSec: number;
    };
  };
  /** Near-live transcription during the recording (pipeline/live/worker.ts). */
  live: {
    /**
     * Guess the meeting's context from the transcript so far and the user's notes (up to 5 LLM calls in the first 15
     * minutes, until the user picks; API only during a meeting: RAM rule) and put it in the whisper prompt
     * (app/live-context.ts). Sends that transcript and the notes to the chosen LLM; with a local one there is no guess.
     */
    autoContext: boolean;
    enabled: boolean;
    /** Safety valve: degrade when two consecutive latency samples exceed this and grow. */
    thresholdMs: number;
    /** …and resume near-live after this long without an incident. */
    recoverMs: number;
    /** Send a short chunk once its track has been silent this long. */
    flushSilenceSec: number;
    /** Suggest terms for the meeting from the live transcript and the notes (app/live-terms.ts). */
    termHints: boolean;
  };
  ram: {
    /** Kept free on top of a model's estimated need before it may load (adapters/models/ram.ts). */
    reserveMb: number;
  };
  asr: {
    /**
     * Which AsrEngine adapter (adapters/asr/engine.ts). Every engine is an HTTP endpoint;
     * switching engine for a benchmark is a config change, never a refactor.
     */
    engine: AsrEngineId;
    /** whisper-local: registry id (see adapters/models/registry.ts) or absolute path to a ggml model. */
    model: string;
    /** Language of new meetings, forced on the engine. Do not auto-detect. Each meeting keeps its own (session.json). */
    language: MeetingLanguage;
    /** ggml spins badly above 4 threads (5–200× slowdown). Never raise this. */
    threads: number;
    /** Use the glossary-built initial_prompt (tầng 1). */
    usePrompt: boolean;
    /** Whisper initial_prompt hard limit is ~224 tokens; keep a margin. */
    promptTokenBudget: number;
    /**
     * Benchmark knob (CLI `--prompt-text`): this exact text replaces the glossary-built prompt
     * sentence. Session terms (tầng 3, Soniox) still come from the tags. Empty = normal tầng 1.
     * Ignored when usePrompt is false. The app never sets it.
     */
    promptText: string;
    /** whisper-local: beam search width (whisper.cpp default is greedy). */
    beamSize: number;
    /**
     * openai-compatible, "Custom" in the app (core/custom.ts): POST {baseUrl}/audio/transcriptions. Sends audio off the machine, unless
     * the address is on it. `models`: the names used with it so far.
     */
    cloud: {
      baseUrl: string;
      model: string;
      models: string[];
      /** Name of the env var holding the API key, for a config written by hand; "" = the key saved in the app, if any. */
      apiKeyEnv: string;
      timeoutMs: number;
    };
    /** hosted: the project's own service through the app (adapters/asr/hosted/), for accounts with Pro. Sends audio off the machine. */
    hosted: {
      /** A version the server offers: "max", "fast". */
      model: string;
      timeoutMs: number;
    };
    /**
     * soniox: Soniox async API (adapters/asr/soniox/soniox.ts), one request per VAD chunk. Sends audio off the
     * machine; the uploaded file and the transcription are deleted right after each chunk.
     */
    soniox: {
      baseUrl: string;
      model: string;
      /**
       * Soniox is one multilingual model: hints, not a forced language. vi + en is the point
       * (code-switching). The whisper hard "language=vi" rule (known pitfall #3) is about whisper's decoder.
       */
      languageHints: string[];
      /** Env var holding the key. The app passes its Keychain-stored key under this name. */
      apiKeyEnv: string;
      /** Whole chunk: upload + queue + transcribe + fetch. */
      timeoutMs: number;
      pollMs: number;
      /**
       * During a recording, stream both tracks to the real-time WebSocket API (pipeline/live/soniox-rt.ts)
       * instead of near-live chunks: final text ~2–5 s after speech, tentative text shown meanwhile.
       * The post-meeting note keeps this transcript; only gaps go through the async API.
       */
      realtime: boolean;
      rtUrl: string;
      rtModel: string;
      /**
       * Soniox's real-time throughput varies, at times below real time. A track whose audio sent − audio processed exceeds this is reconnected from
       * now: the live view stays current, the skipped time is transcribed after the meeting.
       */
      rtMaxLagSec: number;
      /**
       * Track "me" only: close its stream after this long without speech (Silero VAD in the worker)
       * and open a new one when speech starts. Soniox bills the whole stream duration, keepalives
       * included, so an open stream on a silent mic costs as much as speech; "me" is mostly silent
       * (one meeting: 287 s of speech in 69 min). Cost: the first words after a long silence
       * show 2–5 s later (connection setup); 3 s of audio before the detected speech is sent too.
       * 0 = keep it open. "them" is always streamed.
       */
      rtIdleCloseMeSec: number;
      /**
       * Send tầng 1 (session glossary terms + prompt sentence) as Soniox `context`. Off by default:
       * on the 17-min sample every difference it made was wrong
       * ("logo SkyTalk" → "TikTok", "duyệt của sếp" → "ad set", an abbreviation → "SEO") and it caught no
       * extra term. Whisper keeps its prompt. Tầng 3 (lexicon) runs either way.
       */
      useGlossary: boolean;
      /**
       * Soniox `context.general`: short facts ({key, value}, Soniox suggests 2–8, values a name or
       * short label), e.g. domain, topic, people. Sent whenever non-empty, independent of
       * useGlossary. Empty by default; for gomnote-lab A/B (chưa đo).
       */
      general: { key: string; value: string }[];
      /**
       * Soniox `context.terms` from config: sent whenever non-empty, before the session glossary
       * terms (those only with useGlossary). Empty by default; for gomnote-lab A/B (chưa đo).
       */
      terms: string[];
    };
  };
  vad: {
    threshold: number;
    /**
     * Redemption time: after VAD drops below threshold, wait this long before closing the
     * speech region. A pause shorter than this (breath, "ờ…", thinking mid-sentence) stays
     * inside the region, so chunks are not cut there. Near-live closes chunks on this too.
     */
    redemptionMs: number;
    minSpeechMs: number;
    speechPadMs: number;
  };
  chunk: {
    /** Close a chunk at the first VAD boundary after this much audio. */
    targetSec: number;
    /** Never send more than this to whisper (its window is 30 s). */
    maxSec: number;
    /** When a single utterance exceeds maxSec, force-cut with this overlap. */
    forceCutOverlapSec: number;
    /** Long silences inside a chunk are collapsed to this length. */
    maxInnerGapSec: number;
  };
  layers: {
    /** Tầng 3: deterministic phonetic correction. */
    lexicon: boolean;
    /** Tầng 4: LLM correction (only mis-heard terms). */
    refine: boolean;
    /** Summary (needs LLM). */
    summarize: boolean;
  };
  llm: {
    /**
     * "auto": the first API with a key (ANTHROPIC_API_KEY, then OPENAI_API_KEY),
     * else the local model if it is installed, else no LLM (transcript only). See adapters/llm/index.ts.
     */
    provider: "auto" | "anthropic" | "openai" | "local" | "claude-code" | "cloud" | "custom";
    /** Anthropic model. */
    model: string;
    /** OpenAI: Chat Completions API (adapters/llm/openai/openai.ts); key from the environment. */
    openai: { baseUrl: string; model: string; timeoutMs: number };
    /**
     * The user's own Claude Code (`claude -p`, adapters/llm/claude-code/), signed in with their Claude plan.
     * Never picked by "auto": only when chosen. `command` "" = look for `claude` (claude-code.ts findClaude);
     * `model` is what `claude --model` takes: a full model id, as for the Anthropic API (an alias such as "sonnet" works too).
     */
    claudeCode: { command: string; model: string; timeoutMs: number };
    /**
     * The project's own LLM (adapters/llm/cloud/), for accounts with Pro: only through the app, which holds the account.
     * Never picked by "auto". `model`: an id the server offers.
     */
    cloud: { model: string; timeoutMs: number };
    /**
     * "Custom": a service the user gives the address of (core/custom.ts), any that speaks the Chat Completions API. Never
     * picked by "auto". `baseUrl` "" = not set up yet; `models`: the names used with it so far. Its key is in secrets.json, not here.
     */
    custom: { baseUrl: string; model: string; models: string[]; timeoutMs: number };
    local: {
      /** Registry id (adapters/models/registry.ts, kind "llm") or a path with a license manifest. */
      model: string;
      /**
       * Context window. 32k: qwen3.5-9b keeps a KV cache for only 8 of its 32
       * layers, so 32k costs ~1.0 GB of KV and the whole input
       * budget is 24576 tokens — a 50-minute meeting fits in one pass instead of being split
       * and merged. Qwen's card also asks for a long context so thinking has room.
       */
      contextSize: number;
      maxOutputTokens: number;
      threads: number;
      timeoutMs: number;
      /**
       * Let Qwen think before answering at effort ≥ high (the summary). Off: the summary is several
       * times faster with the same topics, and sometimes the thinking never converges. The JSON schema
       * and the rules in code carry what thinking would. It costs
       * some task timestamps, so see docs/design/llm.md before turning it back on.
       */
      thinking: boolean;
      /**
       * Tokens the thinking may use on top of `maxOutputTokens`, when the context has them free
       * (llama-server charges thinking and answer to the same max_tokens; the chat template forces
       * `<think>` open, so the answer only starts once the model writes its way out).
       * Only used when `thinking` is on. 8192: above the
       * ~6.5k seen when thinking finishes. For some meetings it never does, whatever the budget, and the
       * summary would be lost. Past this many the call is stopped and the
       * answer written without thinking (llama-local.ts `chatOrRedo`), so this is also the time
       * wasted before the fallback.
       */
      thinkingTokens: number;
      /**
       * Tầng 4 with the local model. Off: Qwen3-8B made more wrong
       * edits than right ones ("chống gì"→"campaign", "Là"→"La", dropped words) and took
       * minutes. Summary still uses it. Not measured with qwen3.5-9b.
       */
      refine: boolean;
      /**
       * Two-pass summary: an outline of every topic, then the note from transcript + outline.
       * One pass dropped/merged topics in a test. Costs one more call.
       */
      outline: boolean;
      /** Effort of the outline pass ("medium" = no Qwen thinking, faster). */
      outlineEffort: "low" | "medium" | "high" | "xhigh" | "max";
      /**
       * Speed valve (adapters/llm/llama-local/rate.ts): stop a request that runs below this many tokens/s (over 60s)
       * instead of waiting for timeoutMs. 0 = off. Normal on M1: 15–24; a swapping machine: ~1.
       */
      minTokPerSec: number;
      /** Same for reading the prompt (normal: hundreds/s); measured until the first token. */
      minPromptTokPerSec: number;
    };
    refineEffort: "low" | "medium" | "high" | "xhigh" | "max";
    summaryEffort: "low" | "medium" | "high" | "xhigh" | "max";
    /** Cài đặt → Model AI. "auto" = the language most of the transcript is in (domain/lang/meeting-language.ts). */
    summaryLanguage: SummaryLanguage;
    /** After the summary: suggest new glossary terms from the meeting for the app's review queue (domain/lang/term-hints.ts). */
    termHints: boolean;
    /** Segments per tầng-4 window, and read-only context segments on each side. */
    refineWindow: number;
    refineContext: number;
    /** System prompt of tầng 4; "" = the built-in one (domain/prompts/refine.ts REFINE_SYSTEM). For gomnote-lab experiments. */
    refineSystem: string;
    /**
     * System prompt of the summary's writing pass; "" = the built-in one (domain/summarize/summarize.ts SUMMARY_SYSTEM).
     * The tag and user-notes rules are still added when they apply; outline/part/topic passes keep theirs. For gomnote-lab.
     */
    summarySystem: string;
  };
  /**
   * Meeting detection (src/{domain,adapters}/meeting-detect/): a call app holding the mic
   * ≥ minSec = a meeting; released ≥ endGraceSec = over. One switch for apps and browsers, on by
   * default.
   */
  meetingDetect: {
    enabled: boolean;
    minSec: number;
    endGraceSec: number;
    /** Call apps, matched by prefix on what mic-watch reports (bundle id on macOS; see detectTargets for Windows). */
    apps: { name: string; bundle: string }[];
    /**
     * Meetings in a browser: a browser on the mic → read its tab URLs (AppleScript, macOS "Automation"
     * permission per browser) and match `webMeetings`.
     * `mic` = bundle id prefix of the process holding the mic; `app` = the app asked for tabs. */
    browsers: { name: string; mic: string; app: string }[];
    /** Regex on a tab URL: a meeting room, not the site's home page. */
    webMeetings: { name: string; url: string }[];
  };
  ui: {
    /** Cài đặt → Ngôn ngữ giao diện (src/core/i18n/): "en" (default), "vi" or "system" (follow macOS). UI only. */
    language: "vi" | "en" | "system";
    /** macOS: icon in the Dock, icon in the menu bar. Both off counts as both on (app/general.ts): one must stay to reach the app. */
    dock: boolean;
    menuBar: boolean;
  };
  /**
   * What this computer syncs besides the meetings (Cài đặt → Đồng bộ; docs/design/sync.md "Choosing what syncs"). Off = neither
   * sent nor received here. Recordings are not in it: they are never sent.
   */
  sync: {
    /** "My notes" of each meeting. */
    mine: boolean;
    /** Term library and transcription fixes. */
    terms: boolean;
    templates: boolean;
    /** Contacts, and the voice data of the speakers in each meeting. */
    contacts: boolean;
    /** API keys saved in the app (Anthropic, OpenAI, Soniox). Off by default. */
    keys: boolean;
  };
  profile: {
    /** The user's own name: shown instead of "Tôi" in the app (action items, their filter). "" = not set. */
    name: string;
    /**
     * What the user wrote about themselves and their work (Cài đặt → Hồ sơ), e.g. "Nhóm vận hành của một
     * chuỗi bán lẻ, hay bàn về đơn hàng, kho, KPI cửa hàng". Given to every LLM prompt as context (domain/prompts/context.ts), so no prompt
     * assumes a domain. "" = none.
     */
    about: string;
  };
  update: {
    /**
     * Check latest.json (UPDATE_URL, core/app.ts) for a newer version: at launch, then once a day.
     * <PREFIX>_UPDATE_URL points it elsewhere (test).
     */
    check: boolean;
    /** Installed app on macOS: also download the newer version and install it on quit. false = only tell the user, as elsewhere. */
    install: boolean;
    /** A version that is ready: restart into it after a countdown, once nothing is going on (app/update.ts). */
    restart: boolean;
  };
  dataset: {
    /** Off by default: raw / after tầng 3 / final transcripts + audio, aligned by timestamp (CLI `--dataset`). */
    enabled: boolean;
    /** Copy source audio into the dataset folder (otherwise only record its path). */
    copyAudio: boolean;
  };
}

/**
 * The lexicon packs shipped with the app (tầng 3): every `*.json` in `dir`, by name. An entry only acts when its term is in
 * the user's glossary or the meeting's terms, so loading every pack is safe: a pack for a field (marketing, kế toán…) costs
 * a user outside that field nothing. A new field = a new file, no code. Missing dir → none.
 */
export function lexiconPacks(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .sort()
      .map((f) => path.join(dir, f));
  } catch {
    return [];
  }
}

/**
 * Call apps and browsers of meeting detection, as mic-watch names them on this system (matched by prefix):
 * - macOS: the bundle id.
 * - Windows (tools/mic-watch/windows): the package family name of a packaged (MSIX) app, such as the new Teams,
 *   otherwise the executable's file name in lower case. Browsers are asked for the tab in front of each window
 *   (`mic-watch.exe --tabs`, UI Automation), so `app` is the executable too.
 */
function detectTargets(): Pick<Config["meetingDetect"], "apps" | "browsers"> {
  if (process.platform === "win32") {
    return {
      apps: [
        { name: "Microsoft Teams", bundle: "MSTeams_" }, // new Teams: MSTeams_8wekyb3d8bbwe
        { name: "Microsoft Teams", bundle: "teams.exe" }, // classic Teams
        { name: "Zoom", bundle: "zoom.exe" },
      ],
      browsers: [
        { name: "Google Chrome", mic: "chrome.exe", app: "chrome.exe" },
        { name: "Microsoft Edge", mic: "msedge.exe", app: "msedge.exe" },
        { name: "Brave", mic: "brave.exe", app: "brave.exe" },
        { name: "Firefox", mic: "firefox.exe", app: "firefox.exe" },
      ],
    };
  }
  return {
    apps: [
      { name: "Microsoft Teams", bundle: "com.microsoft.teams" },
      { name: "Zoom", bundle: "us.zoom." },
    ],
    browsers: [
      { name: "Google Chrome", mic: "com.google.Chrome", app: "com.google.Chrome" },
      { name: "Microsoft Edge", mic: "com.microsoft.edgemac", app: "com.microsoft.edgemac" },
      { name: "Brave", mic: "com.brave.Browser", app: "com.brave.Browser" },
      { name: "Arc", mic: "company.thebrowser.Browser", app: "company.thebrowser.Browser" },
      // Safari captures in the shared WebKit GPU process; a stray WebKit app on the mic only costs one tab read.
      { name: "Safari", mic: "com.apple.WebKit", app: "com.apple.Safari" },
    ],
  };
}

export function defaultConfig(): Config {
  const home = appSupportDir();
  // The repo, or <Name>.app/Contents/Resources/app when installed (same layout).
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  return {
    paths: {
      // Models and notes live in the app home, run from source or installed: an update replaces the whole .app
      // (writing into it breaks its signature), and deleting or cloning the repo again must not take notes with it.
      // Not ~/Documents: macOS would ask for one more permission.
      modelsDir: env("MODELS_DIR") ?? path.join(home, "models"),
      whisperServer: env("WHISPER_SERVER") ?? path.join(repoRoot, "vendor/whisper.cpp/build/bin", exe("whisper-server")),
      llamaServer: env("LLAMA_SERVER") ?? path.join(repoRoot, "vendor/llama.cpp/build/bin", exe("llama-server")),
      // Only the user's own glossary: tags and terms are created in the app,
      // no seed in the repo. A list so tests can still layer files.
      glossaryFiles: [path.join(home, "data/glossary.json")],
      glossaryStarter: path.join(repoRoot, "data/glossary.starter.json"),
      // Every pack in data/lexicon/ (general + per-field packs), then the user's own file (edits go to the last one).
      lexiconFiles: [...lexiconPacks(path.join(repoRoot, "data/lexicon")), path.join(home, "data/lexicon.json")],
      outputDir: env("OUTPUT_DIR") ?? path.join(home, "notes"),
      datasetDir: env("DATASET_DIR") ?? path.join(home, "dataset"),
      recordingsDir: env("RECORDINGS_DIR") ?? path.join(home, "recordings"),
      // Not isolated per dev run on purpose: RAM is physical, the lock is machine-wide.
      runDir: path.join(home, "run"),
      voicesFile: env("VOICES_FILE") ?? path.join(home, "data/voices.json"),
      micWatch: env("MIC_WATCH") ?? path.join(repoRoot, "vendor", exe("mic-watch")),
    },
    echo: { enabled: true, minPeak: 8, aboveNoiseDb: 3, cutDb: 10 },
    speakers: {
      enabled: true,
      model: "campplus",
      windowSec: 1.5,
      hopSec: 0.75,
      clusterThreshold: 0.65,
      matchThreshold: 0.7,
      minSpeakerSec: 8,
      splitMinSec: 1.5,
      splitMinWords: 2,
      live: { enabled: true, threshold: 0.62, margin: 0.15, minSpeechSec: 1.0 },
    },
    ram: { reserveMb: 512 },
    live: { enabled: true, thresholdMs: 180_000, recoverMs: 600_000, flushSilenceSec: 8, termHints: true, autoContext: true },
    asr: {
      engine: "whisper-local",
      model: "large-v3",
      language: "vi",
      threads: 4,
      usePrompt: true,
      promptTokenBudget: 200,
      promptText: "",
      beamSize: 5,
      cloud: { baseUrl: "", model: "", models: [], apiKeyEnv: "", timeoutMs: 120_000 },
      hosted: { model: "max", timeoutMs: 180_000 },
      soniox: {
        baseUrl: "https://api.soniox.com/v1",
        model: "stt-async-v6",
        languageHints: ["vi", "en"],
        apiKeyEnv: "SONIOX_API_KEY",
        timeoutMs: 180_000,
        pollMs: 500,
        realtime: true,
        rtUrl: "wss://stt-rt.soniox.com/transcribe-websocket",
        rtModel: "stt-rt-v6",
        rtMaxLagSec: 30,
        rtIdleCloseMeSec: 30,
        useGlossary: false,
        general: [],
        terms: [],
      },
    },
    vad: { threshold: 0.5, redemptionMs: 600, minSpeechMs: 250, speechPadMs: 150 },
    chunk: { targetSec: 25, maxSec: 30, forceCutOverlapSec: 1.0, maxInnerGapSec: 1.0 },
    layers: { lexicon: true, refine: true, summarize: true },
    llm: {
      provider: "auto",
      model: "claude-opus-5-6",
      openai: { baseUrl: "https://api.openai.com/v1", model: "gpt-6.2-sol", timeoutMs: 15 * 60_000 },
      claudeCode: { command: "", model: "claude-opus-5-6", timeoutMs: 15 * 60_000 },
      cloud: { model: "max", timeoutMs: 15 * 60_000 },
      custom: { baseUrl: "", model: "", models: [], timeoutMs: 15 * 60_000 },
      local: {
        model: "qwen3.5-9b",
        contextSize: 32768,
        maxOutputTokens: 4096,
        threads: 4,
        timeoutMs: 15 * 60_000,
        refine: false,
        thinking: false,
        thinkingTokens: 8192,
        outline: true,
        outlineEffort: "medium",
        minTokPerSec: 3,
        minPromptTokPerSec: 20,
      },
      refineEffort: "medium",
      summaryEffort: "high",
      summaryLanguage: "auto",
      termHints: true, // mục Thuật ngữ duyệt gợi ý; lọc ≥ 2 lần + "Có phải …?"
      refineWindow: 40,
      refineContext: 5,
      refineSystem: "",
      summarySystem: "",
    },
    meetingDetect: {
      enabled: true,
      minSec: 3, // 10-15 s makes the popup come too late into a meeting
      endGraceSec: 3,
      ...detectTargets(),
      webMeetings: [
        { name: "Google Meet", url: "^https://meet\\.google\\.com/[a-z]{3}-[a-z]{4}-[a-z]{3}" },
        { name: "Zoom", url: "^https://([\\w-]+\\.)?zoom\\.us/wc/" },
      ],
    },
    ui: { language: "en", dock: true, menuBar: true },
    sync: { mine: true, terms: true, templates: true, contacts: true, keys: false },
    profile: { name: "", about: "" },
    update: { check: true, install: true, restart: false },
    dataset: { enabled: false, copyAudio: true },
  };
}

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? (T[K] extends unknown[] ? T[K] : DeepPartial<T[K]>) : T[K] };

function merge<T>(base: T, over: DeepPartial<T> | undefined): T {
  if (!over) return base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined) continue;
    const b = out[k];
    out[k] = v && typeof v === "object" && !Array.isArray(v) && b && typeof b === "object" ? merge(b, v as DeepPartial<typeof b>) : v;
  }
  return out as T;
}

/**
 * Defaults ← config.json (after CONFIG_FIXES) ← overrides (CLI flags), then validated
 * (core/schema/config.ts). A wrong value is a DataFileError naming the field, not a failure later on.
 * An installed app runs only the programs it came with, whatever config.json says: they get its microphone permission (app.ts `env`).
 */
export function loadConfig(file?: string, overrides?: DeepPartial<Config>, installed = INSTALLED): Config {
  let cfg = defaultConfig();
  if (file) {
    const raw = readJsonFile(file);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new DataFileError(file, ["(root): expected an object"]);
    cfg = merge(cfg, fixConfigFile(raw as Record<string, unknown>) as DeepPartial<Config>);
  }
  cfg = merge(cfg, overrides);
  if (installed) {
    const { whisperServer, llamaServer, micWatch } = defaultConfig().paths;
    cfg = merge(cfg, { paths: { whisperServer, llamaServer, micWatch } });
  }
  return parseWith(ConfigSchema, cfg, file ?? "config");
}

export type { DeepPartial };
