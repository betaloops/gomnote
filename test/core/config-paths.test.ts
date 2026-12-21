/** Default folders: the user's data lives in the app home, never next to the code (repo or .app). */
import { afterEach, describe, expect, it, vi } from "vitest";
import { APP } from "../../src/core/app.js";
import { defaultConfig } from "../../src/core/config.js";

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
