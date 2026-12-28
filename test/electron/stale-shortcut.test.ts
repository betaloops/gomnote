/** "Electron.lnk" with our app id makes the Windows taskbar show Electron's logo: removed, and only then. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { removeStaleShortcut } from "../../src/electron/main/stale-shortcut.js";

let appData: string;
let file: string;
beforeEach(() => {
  appData = fs.mkdtempSync(path.join(os.tmpdir(), "shortcut-"));
  file = path.join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Electron.lnk");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "");
});
afterEach(() => fs.rmSync(appData, { recursive: true, force: true }));

const run = (read: () => { appUserModelId?: string }) => removeStaleShortcut({ appData, appId: "local.x", read });

it("removes the shortcut with our id", () => {
  expect(run(() => ({ appUserModelId: "local.x" }))).toBe(file);
  expect(fs.existsSync(file)).toBe(false);
  expect(run(() => ({ appUserModelId: "local.x" }))).toBeNull(); // nothing left: no error
});

it("keeps another program's shortcut, and one it cannot read", () => {
  expect(run(() => ({ appUserModelId: "electron.app.Other" }))).toBeNull();
  expect(run(() => ({}))).toBeNull();
  expect(
    run(() => {
      throw new Error("unreadable");
    }),
  ).toBeNull();
  expect(fs.existsSync(file)).toBe(true);
});
