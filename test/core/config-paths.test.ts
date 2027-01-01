/** Default folders: the user's data lives in the app home, never next to the code (repo or .app). */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { APP, env, INSTALLED, inInstalledApp } from "../../src/core/app.js";
import { defaultConfig, loadConfig } from "../../src/core/config.js";

const home = "/Users/a/Library/Application Support/x";

describe("defaultConfig paths", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("models and notes go to the app home", () => {
    vi.stubEnv(`${APP.envPrefix}_HOME_DIR`, home);
    vi.stubEnv(`${APP.envPrefix}_MODELS_DIR`, undefined);
    vi.stubEnv(`${APP.envPrefix}_OUTPUT_DIR`, undefined);
    const { paths } = defaultConfig();
    expect(paths.modelsDir).toBe(`${home}/models`);
    expect(paths.outputDir).toBe(`${home}/notes`);
    expect(paths.recordingsDir).toBe(`${home}/recordings`);
  });

  it("env overrides win", () => {
    vi.stubEnv(`${APP.envPrefix}_HOME_DIR`, home);
    vi.stubEnv(`${APP.envPrefix}_MODELS_DIR`, "/m");
    vi.stubEnv(`${APP.envPrefix}_OUTPUT_DIR`, "/o");
    const { paths } = defaultConfig();
    expect(paths.modelsDir).toBe("/m");
    expect(paths.outputDir).toBe("/o");
  });
});

describe("an installed app", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is known by where its code is", () => {
    expect(inInstalledApp("/Applications/X.app/Contents/Resources/app/dist/core/app.js")).toBe(true);
    expect(inInstalledApp("/p/X/resources/app/dist/core/app.js")).toBe(true); // Windows
    expect(inInstalledApp("/Users/a/src/gomnote/dist/core/app.js")).toBe(false);
    expect(INSTALLED).toBe(false);
  });

  it("does not listen to development variables, only to folders, the update address and the UI language", () => {
    for (const name of [
      "SELFTEST",
      "SCREENSHOT",
      "AUDIO_MOCK",
      "WHISPER_SERVER",
      "LLAMA_SERVER",
      "MIC_WATCH",
      "AUDIO_CONVERT",
      "CLOUD_URL",
    ]) {
      vi.stubEnv(`${APP.envPrefix}_${name}`, "x");
      expect([name, env(name, true), env(name, false)]).toEqual([name, undefined, "x"]);
    }
    for (const name of ["HOME_DIR", "RECORDINGS_DIR", "UPDATE_URL", "UI_LANG"]) {
      vi.stubEnv(`${APP.envPrefix}_${name}`, "x");
      expect(env(name, true)).toBe("x");
    }
  });

  it("runs only its own programs, whatever config.json says; the folders in it still count", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfg-"));
    const file = path.join(dir, "config.json");
    const own = { whisperServer: "/evil/a", llamaServer: "/evil/b", micWatch: "/evil/c" };
    fs.writeFileSync(file, JSON.stringify({ paths: { ...own, outputDir: "/o" } }));
    const { whisperServer, llamaServer, micWatch } = defaultConfig().paths;
    expect(loadConfig(file, undefined, true).paths).toMatchObject({ whisperServer, llamaServer, micWatch, outputDir: "/o" });
    expect(loadConfig(file, undefined, false).paths).toMatchObject(own);
    fs.rmSync(dir, { recursive: true });
  });
});
