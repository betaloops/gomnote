# 0014. Pro: open client, private server

**Context.** Some features will be paid. The app is MIT ([0012](0012-license-policy.md)): anyone can remove a check that lives only in the app.

**Decision.** A Pro feature is one that needs our server. Its client part (UI, requests) is in this repo under MIT; the server is in a separate
private repo, `gomnote-cloud`. The server decides who may use what and checks every request. In the app, a feature the user has no right to
is visible with a lock; clicking it opens the upgrade dialog. The lock is only display.

**Consequences.**
- No license keys, no closed plugin, no second build of the app.
- What runs entirely on the device stays free. A feature that is free today is never locked.
- The app works fully without an account. Signed out, it only asks the server for the newest version, and sends feedback when the user writes some.
- Losing Pro (expired, signed out) never removes or blocks data on the device.
- Which features are Pro, and how each one works, is decided per feature, not here. Framework: [design/pro.md](../design/pro.md).
