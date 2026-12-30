import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { GeneralService, iconsShown, type GeneralDeps } from "../../src/app/general.js";
import { Store } from "../../src/app/store.js";
import { loadConfig } from "../../src/core/config.js";
import type { AppState } from "../../src/electron/ipc/views.js";

let file: string;
beforeEach(() => (file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "general-")), "config.json")));

function setup(o: Partial<GeneralDeps> = {}) {
  const calls: string[] = [];
  const cfg = loadConfig(fs.existsSync(file) ? file : undefined);
  let login: "on" | "off" | "blocked" = "off";
  const store = new Store({ general: { login: null, update: null, icons: null } } as unknown as AppState);
  const s = new GeneralService({
    cfg,
    configFile: file,
    store,
    login: { read: () => login, write: (on) => void (login = on ? "on" : "off") },
    selfUpdate: { able: true },
    mac: true,
    showIcon: (icon, on) => calls.push(`${icon} ${on}`),
    updateChanged: () => calls.push("update"),
    ...o,
  });
  s.refresh();
  return { s, cfg, store, calls, block: () => (login = "blocked") };
}

describe("GeneralService", () => {
  it("defaults: not at login, downloads on, no restart by itself, both icons", () => {
    expect(setup().store.state.general).toEqual({
      login: "off",
      update: { able: true, install: true, restart: false },
      icons: { dock: true, menuBar: true },
    });
  });

  it("saves each switch, applies it, and tells the window", () => {
    const { s, store, calls } = setup();
    s.set("login", true);
    s.set("updateInstall", false);
    s.set("updateRestart", true);
    s.set("dock", false);
    expect(store.state.general).toEqual({
      login: "on",
      update: { able: true, install: false, restart: true },
      icons: { dock: false, menuBar: true },
    });
    expect(calls).toEqual(["update", "update", "dock false"]);
    const saved = loadConfig(file);
    expect(saved.update).toEqual({ check: true, install: false, restart: true });
    expect(saved.ui).toMatchObject({ dock: false, menuBar: true });
  });

  it("keeps one icon", () => {
    const { s, store, calls } = setup();
    s.set("menuBar", false);
    expect(() => s.set("dock", false)).toThrow(/Keep one/);
    expect(store.state.general.icons).toEqual({ dock: true, menuBar: false });
    expect(calls).toEqual(["menuBar false"]);
  });

  it("both icons off in config.json: both show, and turning one off writes what shows", () => {
    expect(iconsShown({ dock: false, menuBar: false })).toEqual({ dock: true, menuBar: true });
    fs.writeFileSync(file, JSON.stringify({ ui: { dock: false, menuBar: false } }));
    setup().s.set("dock", false);
    expect(loadConfig(file).ui).toMatchObject({ dock: false, menuBar: true });
  });

  it("checks turned off by hand: downloads show as off; turning them on checks again", () => {
    fs.writeFileSync(file, JSON.stringify({ update: { check: false } }));
    const { s, store } = setup();
    expect(store.state.general.update?.install).toBe(false);
    s.set("updateInstall", true);
    expect(loadConfig(file).update).toMatchObject({ check: true, install: true });
  });

  it("shows what the system says about login, and nothing this copy or system lacks", () => {
    const { s, store, block } = setup();
    block();
    s.refresh();
    expect(store.state.general.login).toBe("blocked");
    expect(setup({ login: null, selfUpdate: null, mac: false }).store.state.general).toEqual({ login: null, update: null, icons: null });
  });
});
