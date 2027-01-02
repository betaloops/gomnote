/**
 * App UI (design/App_UI.html): home = sidebar + meeting list; a meeting = full window,
 * notes on the left and the transcript card on the right; settings = its own pane.
 *
 * Entry module of the app window (ES modules, no bundler: app.html loads it with type="module").
 * The views live in app/ (one module each); their shared state is one object, `S` (app/state.ts).
 * This module wires them up in order: each module's DOM listeners (install…), then main's events, then
 * the first render. All data comes from main through window.bridge. Markup is built with the `html`
 * tag, which escapes every value that is not markup itself (app/html.ts).
 */
import { $, B, S, installState } from "./app/state.js";
import { installUi, toast } from "./app/ui.js";
import { renderMain, renderRestartBar, renderSidebar, tick } from "./app/shell.js";
import { renderFoot } from "./app/profile-menu.js";
import { installAiModels, patchModelProgress } from "./app/ai-models.js";
import { openStarted, startNew } from "./app/home.js";
import { cmpTargets, loadCompare, requestStop, stopPlaying } from "./app/meeting.js";
import { closePlayer, ensurePlayer, master, playerDur, seekPlayer } from "./app/player.js";
import { closePeek, installPeek } from "./app/peek.js";
import { renderTx } from "./app/transcript.js";
import { patchLevels } from "./app/live.js";
import { installLineDrag } from "./app/line-drag.js";
import { installLineEdit } from "./app/line-edit.js";
import { installNotesEdit } from "./app/notes-edit.js";
import { installRich } from "./app/rich.js";
import { go, installActions, loadDetail, loadMeetings } from "./app/actions.js";
import { installLockDialog, lockChanged } from "./app/lock.js";
import { installPdfDialog } from "./app/pdf-dialog.js";
import { installFeedback } from "./app/feedback.js";
import { greetSignedIn, renderSigningIn } from "./app/account.js";
import { installSync, offerSync, syncChanged } from "./app/sync.js";
import { installOnboarding, onboardAccountChanged, openOnboard, renderOnboard } from "./app/onboarding.js";

// Listeners and setup of each module, in the order the single script had them.
installState();
installUi();
installActions();
installPeek();
installLineEdit();
installRich();
installNotesEdit();
installLineDrag();
installAiModels();
installLockDialog();
installPdfDialog();
installFeedback();
installSync();
installOnboarding();

// ───────────────────────── events from main ─────────────────────────

B.on("state", (s) => {
  const prev = S.st;
  S.st = s;
  lockChanged();
  if (prev && prev.settingsRev !== s.settingsRev && S.settings)
    void B.getSettings().then((x) => {
      S.settings = x;
      renderMain();
    });
  greetSignedIn(); // before the offer of sync, which it includes
  offerSync();
  syncChanged(prev);
  renderRestartBar();
  renderSigningIn();
  const statusChanged =
    prev?.recording?.id !== s.recording?.id || prev?.processing?.id !== s.processing?.id || prev?.queue.join() !== s.queue.join();
  if (prev?.recording?.id !== s.recording?.id) {
    if (s.recording) {
      stopPlaying();
      closePeek();
      closePlayer();
    }
    S.liveSegs = [];
    S.livePartials = {};
    if (s.recording)
      void Promise.all([B.getLive(), B.getPartials()]).then(([x, p]) => {
        S.liveSegs = x;
        S.livePartials = p;
        renderMain(true);
      });
    openStarted();
  }
  if (prev && (prev.features?.llm !== s.features?.llm || prev.account?.state !== s.account?.state)) onboardAccountChanged();
  if (s.onboarding && !S.ob) openOnboard();
  else if (!s.onboarding && S.ob) {
    S.ob = null;
    renderOnboard();
  }
  // termsPending: the count on the profile button, and Cài đặt → Thuật ngữ reloads its queue.
  if (statusChanged || prev?.termsPending !== s.termsPending || JSON.stringify(prev?.folders) !== JSON.stringify(s.folders)) {
    renderSidebar();
    S.reloading = true;
    void loadDetail().finally(() => {
      S.reloading = false;
      renderMain();
    });
  } else {
    renderFoot();
    // Main often pushes twice in a row (a recording stops, downloads go on): not the old meeting under the new state.
    if (!S.reloading) renderMain();
  }
});

B.on("toast", (m) => toast(m, 0));

// Model downloads: states re-render the settings view (its key), progress is patched in place.
B.on("models", (m) => {
  S.models = m;
  if (S.route.view !== "settings") return;
  renderMain();
  patchModelProgress();
});

B.on("partial", (p) => {
  if (p.text) S.livePartials[p.track] = { start: p.start, text: p.text };
  else delete S.livePartials[p.track];
  const el = $("#txBody");
  if (!el || !S.st?.recording || S.route.view !== "meeting" || S.route.id !== S.st.recording.id) return;
  const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 40;
  renderTx();
  if (atBottom) el.scrollTop = el.scrollHeight;
});

B.on("live", (segs) => {
  S.liveSegs.push(...segs);
  const el = $("#txBody");
  if (!el || !S.st?.recording || S.route.view !== "meeting" || S.route.id !== S.st.recording.id) return;
  const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 40;
  renderTx();
  if (atBottom) el.scrollTop = el.scrollHeight;
});

B.on("levels", (l) => {
  patchLevels(l);
});

B.on("meetings", () => {
  void loadMeetings()
    .then(loadDetail)
    .then(() => renderMain());
});

// Meetings can appear from outside the app (cli `import`, a CLI run): refresh on focus.
window.addEventListener("focus", () => {
  void loadMeetings()
    .then(loadDetail)
    .then(() => renderMain());
});

B.on("nav", (n) => {
  // "Cuộc họp mới" (⌘N, tray): record right away, like the button.
  if (n.view === "new") void startNew();
  else if (n.view === "onboarding") openOnboard(n.step);
  // Tray "Dừng": save the notes being typed, then stop (requestStop).
  else if (n.view === "stop") void requestStop();
  else if (n.view === "terms") {
    S.setPane = "terms";
    void go({ view: "settings" });
  } else if (n.view === "settings") {
    if (
      n.pane === "prefs" ||
      n.pane === "models" ||
      n.pane === "terms" ||
      n.pane === "templates" ||
      n.pane === "profile" ||
      n.pane === "sync"
    )
      S.setPane = n.pane;
    void go({ view: "settings" });
  } else if (n.view === "contacts") {
    void go({ view: "contacts" });
  } else if (n.view === "home") {
    // Dev screenshot "folder:<id>": that folder's page.
    S.folderSel = n.folder ?? null;
    void go({ view: "home" });
  } else
    void go({ view: "meeting", id: n.id }, { tab: n.tab === "speakers" ? "speakers" : n.tab === "notes" ? "notes" : undefined }).then(
      () => {
        // The dev screenshots below show the transcript column.
        if (n.tab === "compare" || n.tab === "play" || n.tab === "steps") {
          S.txFor = n.id;
          renderMain(true);
        }
        // Dev screenshot "<id>:compare": the transcript compared with the newest other version.
        const t = n.tab === "compare" && S.detail ? cmpTargets(S.detail) : [];
        if (S.detail && t.length) void loadCompare(S.detail.id, t[t.length - 1]!);
        // Dev screenshot "<id>:play": the player moved to 40% of the meeting (no sound), paragraph marked.
        const p = n.tab === "play" && S.detail ? ensurePlayer(S.detail) : null;
        if (p) master(p).addEventListener("loadedmetadata", () => seekPlayer(p, playerDur(p) * 0.4), { once: true });
        // Dev screenshot "<id>:steps": the steps and the context panel open.
        if (n.tab === "steps" && S.detail) {
          S.runOpen = S.ctxOpen = S.detail.id;
          renderMain(true);
        }
      },
    );
});

setInterval(() => {
  tick();
  if (S.st?.update?.restartAt) renderRestartBar();
}, 1000);

void (async () => {
  S.st = await B.getState();
  document.title = S.st.appName;
  if (S.st.recording) [S.liveSegs, S.livePartials] = await Promise.all([B.getLive(), B.getPartials()]);
  await loadMeetings();
  await go(S.st.recording ? { view: "meeting", id: S.st.recording.id } : { view: "home" });
  if (S.st.onboarding) openOnboard();
})();
