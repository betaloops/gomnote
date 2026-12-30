/**
 * Cài đặt → Tuỳ chọn → Chung: open at login, updates, where the app shows on macOS. The system keeps the first one, config.json
 * the others. What each does is Electron's (electron/main/presence.ts, main.ts); the rules are here.
 */
import type { Config } from "../core/config.js";
import { t } from "../core/i18n/index.js";
import type { GeneralSettings, GeneralSwitch } from "../electron/ipc/views.js";
import { writeUiIcon, writeUpdateSetting } from "./settings.js";
import type { Store } from "./store.js";

export interface GeneralDeps {
  cfg: Pick<Config, "ui" | "update">;
  configFile: string;
  store: Store;
  /** null = this copy cannot be opened at login (run from source). */
  login: { read: () => "on" | "off" | "blocked"; write: (on: boolean) => void } | null;
  /** null = the app never replaces itself on this system; else whether this copy can. */
  selfUpdate: { able: boolean } | null;
  /** The Dock and the menu bar exist here. */
  mac: boolean;
  showIcon: (icon: "dock" | "menuBar", on: boolean) => void;
  updateChanged: () => void;
}

/** At least one way back to the app: a config.json with both off counts as both on. */
export function iconsShown(ui: { dock: boolean; menuBar: boolean }): { dock: boolean; menuBar: boolean } {
  return ui.dock || ui.menuBar ? { dock: ui.dock, menuBar: ui.menuBar } : { dock: true, menuBar: true };
}

export class GeneralService {
  constructor(private readonly d: GeneralDeps) {}

  view(): GeneralSettings {
    const { cfg, login, selfUpdate, mac } = this.d;
    return {
      login: login?.read() ?? null,
      // Without checks there is nothing to download, whatever `install` says.
      update: selfUpdate && { able: selfUpdate.able, install: cfg.update.check && cfg.update.install, restart: cfg.update.restart },
      icons: mac ? iconsShown(cfg.ui) : null,
    };
  }

  /** The login item can be changed in the system's settings too: call when the user comes back to the app. */
  refresh(): void {
    const next = this.view();
    if (JSON.stringify(next) === JSON.stringify(this.d.store.state.general)) return;
    this.d.store.state.general = next;
    this.d.store.changed();
  }

  set(key: GeneralSwitch, on: boolean): void {
    const { configFile, cfg } = this.d;
    switch (key) {
      case "login":
        this.d.login?.write(on);
        break;
      case "dock":
      case "menuBar": {
        if (!this.d.mac) return;
        const next = { ...iconsShown(cfg.ui), [key]: on };
        if (!next.dock && !next.menuBar) throw new Error(t("Keep one of the two, or there is no way back to the app."));
        for (const icon of ["dock", "menuBar"] as const) {
          if (cfg.ui[icon] === next[icon]) continue;
          writeUiIcon(configFile, icon, next[icon]);
          cfg.ui[icon] = next[icon];
        }
        this.d.showIcon(key, on);
        break;
      }
      case "updateInstall":
        // `check` off is only set by hand in config.json; asking for downloads takes it back.
        if (on && !cfg.update.check) this.write("check", true);
        this.write("install", on);
        this.d.updateChanged();
        break;
      case "updateRestart":
        this.write("restart", on);
        this.d.updateChanged();
        break;
    }
    this.refresh();
  }

  private write(key: keyof Config["update"], on: boolean): void {
    writeUpdateSetting(this.d.configFile, key, on);
    this.d.cfg.update[key] = on;
  }
}
