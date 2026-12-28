# 0001. Electron + TypeScript

**Context.** One person building it; needs a desktop app that records meetings. Dev machine: Apple Silicon M1, 16 GB.

**Decision.** Electron + TypeScript (ESM, `tsc`, no bundler). Platform-specific code (capture, permissions, meeting detection) is written
for the platform at hand, with no early abstraction for others.

**Consequences.**
- One language for the app, CLI and pipeline; the CLI runs on Electron's own Node (`ELECTRON_RUN_AS_NODE`), no system
  node needed, same ABI for `onnxruntime-node`.
- Self-update on macOS with Electron's own `autoUpdater`, no library ([design](../design/app.md#self-update-macos)); elsewhere only a notice.
- Out of scope for v1: account/login/sync, Notion/Slack integration.
- Note for Windows: Teams plays to the *default communication device*, and process loopback does not capture
  Teams.
