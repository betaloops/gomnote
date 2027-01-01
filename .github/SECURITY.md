# Security

## Reporting a vulnerability

**Don't open a public issue.** Use *Report a vulnerability* in the repo's **Security** tab on GitHub (private vulnerability
reporting), or email **hello@gomnote.app**. Include the version/commit, how to reproduce, and the impact. The project has a single maintainer: we aim to respond
within 7 days and will credit you when the fix is published, if you wish.

Scope: code in this repo (app, CLI, scripts). Vulnerabilities in whisper.cpp, llama.cpp, Electron or API services should be reported to
those projects; if Gomnote uses them in a way that makes the vulnerability worse, report it here.

## Where data goes

Gomnote records meetings, so most of its data is sensitive. By default everything stays on the machine.

| Data | Where | Leaves the machine when |
|---|---|---|
| Audio (`me.opus`, `them.opus`) | `~/Library/Application Support/gomnote/recordings/` | Only when you choose a cloud ASR engine (Soniox, OpenAI-compatible, or Gomnote AI: through our server, which can read it and keeps none of it) |
| Transcript, "My notes" | `.md` / `.note.json` / `notes.md` | Sent to the chosen LLM (Anthropic, OpenAI, your own Claude Code) for refine and summary, and during the meeting (minutes 4 to 15, at most 5 times, with the folder's name and "About you and your work") to guess its context. The guess can be turned off with `live.autoContext: false`. With the "On-device" LLM nothing is sent, even if an API key is saved. With Gomnote AI: through our server, which can read it and keeps none of it. With sync on: to our server, end-to-end encrypted |
| Voice features (`voices.json`) | `data/`, mode 0600, no audio | Only with sync on, end-to-end encrypted (biometric data; not included in the dataset) |
| Dataset (audio + transcript of each layer) | `dataset/`, **off by default** (enable with `--dataset`) | Never |
| API keys | `secrets.json` (0600), encrypted with the Keychain via `safeStorage` | Only to that provider itself |
| Account (optional): email, Google account ID, name, "About you and your work" | `secrets.json`, `config.json`; our server | When you sign in. Not end-to-end encrypted |

Soniox: the app deletes the file and the transcription on Soniox right after fetching the result (by default they keep them for 30 days). Real-time mode
uploads no file, it only streams.

## Related design

- **Sync** ([design](../docs/design/sync.md#keys)): content is encrypted on the device with AES-256-GCM (WebCrypto); the server never gets a key.
- **API keys** are not in `config.json`, on the command line or in logs; they reach child processes only through environment variables. "Check" on a key only
  calls `GET /models`, it sends no transcript/audio.
- **Gomnote AI** ([design](../docs/design/cloud-llm.md)): not end-to-end encrypted. The account's token stays in the app; its child process reaches the server through a listener on
  `127.0.0.1` with a random port and a random secret path.
- **Local models** (`whisper-server`, `llama-server`) listen on `127.0.0.1`, on a random port.
- **The renderer** runs sandboxed, with `contextIsolation`, and a CSP that blocks inline scripts/styles. Markup is built with the `` html`…` `` tag: every inserted value
  is escaped, except markup also built with that tag, so forgetting to escape is impossible (transcripts and summaries are untrusted data: speech in a meeting can contain HTML).
- **IPC:** every command checks the calling window and validates its parameters with zod (`src/electron/ipc/`).
- **Audio for the player** is served through a custom protocol (`meeting-audio://`): the meeting id and track name are checked against a pattern; paths are not accepted.
- **Downloaded models** are verified with SHA-256 (`src/adapters/models/registry.ts`).
- **Installed app:** ignores the development variables (`GOMNOTE_SELFTEST`…) and program paths in `config.json`, so that another program cannot use them to borrow its microphone permission
  ([details and limits](../docs/design/release.md#fuses)).
- **System permissions:** Microphone, System Audio Recording; optionally Automation (reading the browser tab URL to recognize Google Meet). Meeting
  detection reads *which process is using the mic* through CoreAudio; it does not open the mic.

## What users should know

Tell everyone in the meeting that you are recording. Voice is personal data (in Vietnam: the Law on Personal Data Protection, 91/2025/QH15).
