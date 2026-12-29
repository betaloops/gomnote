/**
 * The app menu, the tray menu and the tray title, as plain templates: main builds them with
 * Menu.buildFromTemplate. The tray shows status only (recording timer, processing), never a sound.
 */
import type { MenuItemConstructorOptions } from "electron";
import { APP } from "../../core/app.js";
import { t } from "../../core/i18n/index.js";
import type { AppState } from "../ipc/views.js";

export function clock(ms: number): string {
  const s = Math.floor(ms / 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  return h ? `${h}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}` : `${p(Math.floor(s / 60))}:${p(s % 60)}`;
}

/** Title next to the tray icon. Without the template image (assets/ missing) the title IS the icon: never empty then. */
export function trayTitle(s: AppState, hasImage: boolean, now = Date.now()): { title: string; tooltip: string } {
  const mark = hasImage ? "" : " ◎";
  let title = mark;
  if (s.recording) title = ` ● ${clock(now - s.recording.startedAt)}`;
  else if (s.processing) title = `${mark} …`;
  return { title, tooltip: s.processing ? t("{app} — processing", { app: APP.name }) : APP.name };
}

export interface MenuActions {
  show: () => void;
  newRecording: () => void;
  stop: () => void;
  /** The meeting just stopped (AppState.stopped): record on into it, or make its notes. */
  continueRecording: () => void;
  createNotes: () => void;
  quit: () => void;
  settings: () => void;
  /** Cài đặt → Model AI (the download line in the tray). */
  models: () => void;
  welcome: () => void;
  openNotes: () => void;
  openRecordings: () => void;
  /** The newer version (app/update.ts): restart into it when it is ready, else open its page. */
  update: () => void;
}

/** The tray's line for the model downloads (app/models.ts summary). */
export function downloadLine(d: NonNullable<AppState["download"]>): string {
  switch (d.state) {
    case "downloading":
      return t("Downloading models · {pct}%", { pct: d.pct });
    case "paused":
      return t("Model download paused while recording");
    case "retrying":
      return t("Model download: no connection, retrying");
    default:
      return t("Model download failed");
  }
}

export function trayMenuTemplate(s: AppState, a: MenuActions): MenuItemConstructorOptions[] {
  const r = s.recording;
  const dl: MenuItemConstructorOptions[] = s.download ? [{ label: downloadLine(s.download), click: a.models }] : [];
  const up: MenuItemConstructorOptions[] = s.update
    ? [
        s.update.ready
          ? {
              label: t("Restart to update to {version}", { version: s.update.version }),
              enabled: !(s.recording || s.busy || s.processing || s.queue.length),
              click: a.update,
            }
          : { label: t("New version {version} available…", { version: s.update.version }), click: a.update },
      ]
    : [];
  return [
    { label: t("Open {app}", { app: APP.name }), click: a.show },
    ...dl,
    ...up,
    { type: "separator" },
    ...(r
      ? [{ label: t("Stop recording"), enabled: !s.busy, click: a.stop }]
      : [
          ...(s.stopped
            ? [
                { label: t("Continue recording"), enabled: !s.busy, click: a.continueRecording },
                { label: t("Create notes"), enabled: !s.busy, click: a.createNotes },
              ]
            : []),
          { label: t("Start recording"), enabled: !s.busy, click: a.newRecording },
        ]),
    { type: "separator" },
    { label: t("Quit"), click: a.quit },
  ];
}

export function appMenuTemplate(a: MenuActions, mac = process.platform === "darwin"): MenuItemConstructorOptions[] {
  return [
    {
      label: APP.name,
      submenu: [
        { role: "about", label: t("About {app}", { app: APP.name }) },
        { type: "separator" },
        { label: t("Settings…"), accelerator: "CmdOrCtrl+,", click: a.settings },
        { label: t("Welcome guide…"), click: a.welcome },
        { type: "separator" },
        // Hiding the app is a macOS thing (no such role elsewhere).
        ...(mac
          ? ([
              { role: "hide", label: t("Hide {app}", { app: APP.name }) },
              { role: "hideOthers", label: t("Hide Others") },
              { type: "separator" },
            ] as const)
          : []),
        { role: "quit", label: t("Quit {app}", { app: APP.name }) },
      ],
    },
    {
      label: t("File"),
      submenu: [
        // Starts recording right away (renderer: startNew); folder and tags are picked on the live screen.
        { label: t("New recording"), accelerator: "CmdOrCtrl+N", click: a.newRecording },
        { type: "separator" },
        { label: t("Open notes folder"), click: a.openNotes },
        { label: t("Open recordings folder"), click: a.openRecordings },
        { type: "separator" },
        { role: "close", label: t("Close Window") },
      ],
    },
    { role: "editMenu", label: t("Edit") },
    {
      label: t("View"),
      submenu: [
        { role: "reload", label: t("Reload") },
        { role: "toggleDevTools", label: t("Developer Tools") },
        { type: "separator" },
        { role: "togglefullscreen", label: t("Toggle Full Screen") },
      ],
    },
    { role: "windowMenu", label: t("Window") },
  ];
}
