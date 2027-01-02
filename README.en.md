<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-for-dark-bg.svg">
    <img src="assets/logo-for-light-bg.svg" alt="Gomnote" width="320">
  </picture>
</h1>

**Gomnote — turns meetings into notes, even when you mix English into your Vietnamese** · [gomnote.app](https://gomnote.app)

[Tiếng Việt](README.md) · **English**

Records meetings (Teams, Meet, Zoom) and turns them into a transcript and summary notes.
Built for the way Vietnamese people talk in meetings: Vietnamese with English words
mixed in, like "deadline", "review", "KPI" and "follow up".
Works for anyone, any team, any industry: your own jargon goes into the term library.

> Status: **official release**, with installers for Mac and Windows. Download from [GitHub Releases](https://github.com/betaloops/gomnote/releases).

## Your data stays on your computer

By default **Gomnote sends nothing out**. Recognition, proofreading and summarizing all run on your computer, and everything
the app makes is stored there too:

- **Recordings** (`me.opus`, `them.opus`)
- **Transcripts**
- **Summaries and action items** (one `.md` file per meeting)
- **"My notes"**
- **Saved voices** (voice features only, never audio)
- **Term library and settings**

No account needed. They are plain files: you can open, copy, back up or delete them yourself.
Data leaves your computer only when you turn on a cloud service or sync yourself (see [Privacy](#privacy)).

<img src="docs/screenshots/en-meeting.webp" alt="A meeting in Gomnote: AI summary and action items on the left, transcript with speaker names and playback on the right" width="100%">

## How it works

```
audio → Silero VAD → chunk 25–30s → whisper large-v3 (vi, runs locally, Metal)
      → speaker separation (voices you have named get their name)
      → fix terms with the transcription fix table → LLM refines remaining terms → summary → .md
```

- Speech recognition runs **on your computer** (whisper.cpp). Refining and summarizing also run **on your computer** by default
  (Qwen3.5-9B via llama.cpp): nothing leaves the machine. With an API key you can switch to Anthropic or OpenAI (model selectable),
  or use any OpenAI-compatible service by its base URL (OpenRouter, Ollama…).
- Speakers: the mic side is "Me". When people in one room share the mic, that side is split by voice too. The speaker side (or an imported file) is split by voice into
  numbered speakers. Listen to a sample and name them in the app; later meetings label that person automatically. Only voice
  features (a list of numbers) are stored, no audio, on your computer (`~/Library/Application Support/gomnote/data/voices.json`);
  you can delete them in Settings.
- One markdown file per meeting: title, sections by topic (what was decided, issues, key numbers, with timestamps), "Action items"
  as a checklist, "My notes" (if any), then the timestamped transcript.
- Export a meeting as a PDF to send to others: the summary, plus the transcript and "My notes" if you choose.
- During the meeting the transcript appears gradually, about 40–60 seconds behind speech (near-live). If the computer can't keep up
  (more than 3 minutes behind and still growing) or there isn't enough RAM, the app pauses this part and says so in the window.
  Anything skipped is recognized after the meeting. Whisper and the local LLM are never in RAM at the same time.

## Screenshots

<table>
  <tr>
    <td width="50%" valign="top"><img src="docs/screenshots/en-live.webp" alt="Recording: the transcript appears about a minute behind; people with a saved voice are recognized"><br><sub>Recording: the transcript appears about a minute behind; people with a saved voice are recognized</sub></td>
    <td width="50%" valign="top"><img src="docs/screenshots/en-home.webp" alt="Home: meetings by day and folder, with action items done"><br><sub>Home: meetings by day and folder, with action items done</sub></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src="docs/screenshots/en-speakers.webp" alt="Speakers: listen and name each voice once; later meetings label that person automatically"><br><sub>Speakers: listen and name each voice once; later meetings label that person automatically</sub></td>
    <td width="50%" valign="top"><img src="docs/screenshots/en-templates.webp" alt="Summary templates: change the sections to fit how you meet, with a preview of the summary"><br><sub>Summary templates: change the sections to fit how you meet, with a preview of the summary</sub></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src="docs/screenshots/en-terms.webp" alt="Term library: your own jargon, used to bias recognition and fix misheard terms"><br><sub>Term library: your own jargon, used to bias recognition and fix misheard terms</sub></td>
    <td width="50%" valign="top"><img src="docs/screenshots/en-models.webp" alt="AI models: choose the speech and summary models; both run on your computer by default"><br><sub>AI models: choose the speech and summary models; both run on your computer by default</sub></td>
  </tr>
</table>

<img src="docs/screenshots/en-prompt.webp" alt="When the app sees Teams, Zoom or Meet holding the mic, this popup asks whether to record" width="416"><br><sub>When the app sees Teams, Zoom or Meet holding the mic, this popup asks whether to record</sub>

<sub>Sample data: scripted meetings read by a text-to-speech voice, run through the real pipeline (whisper large-v3 + the local LLM). The other meetings in the Home list are written by hand.</sub>

## Requirements

- **macOS**: macOS 14 or later, Apple Silicon (M1 or later), 16 GB RAM
- **Windows**: Windows 10 or later, 64-bit, 16 GB RAM
- **Linux**: coming soon
- With less than 16 GB of memory, speech recognition still runs on the computer; summaries then use a cloud service
- To build from source on macOS: [Node.js](https://nodejs.org) ≥ 22, Xcode Command Line Tools (`xcode-select --install`), CMake (`brew install cmake`)

## Installation

Get the file for your computer from [GitHub Releases](https://github.com/betaloops/gomnote/releases):

- **macOS** (`.dmg`): open it, drag Gomnote into Applications and open the app from there. Later versions install themselves.
- **Windows** (`.exe`): run the installer, no administrator needed. It is not signed yet: if Windows says "Windows protected your PC", choose **More info** → **Run anyway**.
  The app tells you when there is a new version to download.

On first launch the app walks you through setup and asks before downloading the models it needs (whisper `large-v3` and the local LLM, about 9 GB; only whisper,
about 3 GB, if a cloud service writes the summaries or the computer has less than 16 GB of memory).
Summaries use the local LLM by default; to use Anthropic or OpenAI instead, enter an API key in Settings (⌘,) → AI models.

### Run from source

```bash
git clone https://github.com/betaloops/gomnote.git
cd gomnote
npm run app
```

The first `npm run app` installs the npm packages and builds `whisper-server`, `llama-server` and the meeting detection helper
(a few minutes); later runs skip what is already done and rebuild only when a pinned version changes.

## Usage

The app opens one window: the home page lists meetings by folder (searchable by name). Open a meeting: the
**AI summary** tab is also a menu, with **My notes**, the summary templates that fit the meeting and **Summarize again**. The **Transcript** button opens the transcript with a playback bar beside it.
Point at a timestamp in the summary to read what was said there, or to play it.
The interface is in English by default; switch to Vietnamese in Settings (⌘,) → Interface language.

Click **New recording** (⌘N): the app starts recording right away, into the folder open in the sidebar. When the app sees
Teams/Zoom/Google Meet holding the mic, a small popup asks whether to record (it only asks, it never records on its own). While
recording, the transcript appears gradually below (about a minute behind).
Click **■ Stop** when the meeting ends or takes a break. Nothing happens by itself then: **Resume** goes on in the same meeting (the break is left out),
**Create notes** (its arrow lists the templates that fit) makes the summary, which shows up in the app after a few minutes (plus a `.md` file in `~/Library/Application Support/gomnote/notes/`).
Closing the window keeps the app running (and recording, if it is): use the `◎` / `● mm:ss` icon in the menu bar
to reopen or stop. Quit with ⌘Q.

On first launch, the app walks you through granting **Microphone** and **System audio recording** permissions (for "Gomnote").
If you denied them by mistake: System Settings → Privacy & Security → turn them back on for Gomnote, then reopen the app.

- Records 2 separate tracks: `me.opus` (mic, labeled **Me**) and `them.opus` (system audio, labeled **Them**),
  in `~/Library/Application Support/gomnote/recordings/<date-time>/`.
- If the app is killed, at most the last 1 second is lost. On next launch the app asks: process what was recorded, or keep recording.
- With the laptop **lid closed** the built-in mic is off: use your headset mic.
- System audio includes **everything** playing (notifications, music): turn those down during meetings.

## Privacy

- **Nothing about your meetings is sent out by default.** Recording, recognition (whisper.cpp), proofreading and summarizing
  (Qwen3.5-9B via llama.cpp) all run on your computer.
- **Everything is stored on your computer:**
  - recordings and "My notes": `~/Library/Application Support/gomnote/recordings/<date-time>/` (`me.opus`, `them.opus`, `notes.md`);
  - transcript + summary + action items: one `.md` file (and a `.note.json`) per meeting, in `~/Library/Application Support/gomnote/notes/`;
  - saved voices (numbers only, no audio), term library, settings: `~/Library/Application Support/gomnote/data/` and `config.json`;
  - downloaded models: `~/Library/Application Support/gomnote/models/`;
  - API keys (if you add any): encrypted with the system keychain.
- Data leaves your computer **only when you choose a cloud service, sign in or send feedback yourself**:
  - a cloud LLM (Anthropic or OpenAI with your API key, your own Claude Code, or a service whose base URL you enter): the transcript and "My notes" (not audio) are sent for proofreading and summarizing, and when you ask the AI about a line of the summary. "About you and your work" goes along;
  - **during the meeting**, between minutes 4 and 15, the app sends the transcript so far, "My notes", the folder's name and "About you and your work" to the cloud LLM, at most 5 times, to guess what the meeting is about, so that terms are recognized better.
    With the on-device LLM this step does not run and nothing is sent, even if an API key is saved.
    Turn it off with `"live": { "autoContext": false }` in `config.json`;
  - Gomnote AI (Pro, only when you choose it): as the text model, the same text goes to our server; as the speech model, the **audio** of the meeting and its terms do. Our server passes
    them on to outside AI services, listed on [gomnote.app/privacy](https://gomnote.app/privacy). This is not end-to-end encrypted, so our server could read it, but keeps none of it:
    only the time, model, amount of text or audio, cost and any error of each request, for 400 days;
  - a cloud recognition engine (Soniox, or a service whose base URL you enter): audio **is sent** to that service.
    With Soniox, the app deletes the file and result on Soniox right after fetching them.
  - an account (optional, sign in with Google or Microsoft): our server stores your email, the ID of your Google or Microsoft account, name and "About you and your work".
    Signed out, the app only asks that server whether there is a new version, and sends feedback when you write some.
  - feedback (only when you choose "Send feedback…" in the profile menu and send it): our server stores what you write, your email if you leave one, the versions of the app and your system, and the app's language, for 400 days.
    Nothing from your meetings, no log and no account goes along.
  - sync between your computers (Pro, off until you turn it on): transcripts, summaries, "My notes", folders, terms, templates and contacts,
    including voice data. "My notes", terms, templates and contacts can each be left out in Settings → Sync. Your API keys only sync if you turn that on there. All of it is **encrypted on your computer first**, and we have no key to read it. Recordings are never sent.
    The server does see your account, the number and size of meetings, and when they change. If you lose the recovery code and every computer
    that is set up, nobody can recover what is on the server.
  - What we keep, for how long, and how to delete it: [gomnote.app/privacy](https://gomnote.app/privacy) (in Vietnamese).
- Other network use, none of which carries your meetings:
  - first setup downloads the models (from Hugging Face): download only;
  - once a day the app asks our server (`https://notes.gomnote.app/v1/latest.json`) for the newest version (it sends only the app name + version
    number, never your account).
    Turn it off with `"update": { "check": false }` in `config.json`;
  - installed on macOS, the app then downloads the new version (from GitHub) and installs it when you quit. To be told only, turn off "Download updates automatically" in Settings → Preferences.
- The dataset (a copy of the audio + the transcript at each step, for measuring quality) is **off by default**. Turn it on with
  `"dataset": { "enabled": true }` in `config.json`; when on, it stays only on your computer
  (`~/Library/Application Support/gomnote/dataset/`).
- **Tell everyone in the meeting that you are recording.** Voice is personal data
  (in Vietnam: the Law on Personal Data Protection, 91/2025/QH15).
- Wear headphones: without them the mic also picks up the speakers. When making the notes, the app removes that sound from "Me" on your computer; the transcript while recording still has it.

## Contributing

PRs are welcome: read [CONTRIBUTING.md](.github/CONTRIBUTING.md) first. Docs: [docs/](docs/README.md) (architecture, design by area);
settled decisions: [docs/decisions/](docs/decisions/). Before your first PR you need to sign the [CLA](.github/CLA.md) (a bot guides you in the PR).
Code of conduct: [CODE_OF_CONDUCT.md](.github/CODE_OF_CONDUCT.md).
Reporting security vulnerabilities: [SECURITY.md](.github/SECURITY.md), don't open a public issue.

## Changelog

[CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE) © 2026 betaloop. Third-party software: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
