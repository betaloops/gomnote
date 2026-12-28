/** Onboarding (src/app/onboarding.ts): who sees it, which step a view names. */
import { describe, expect, it } from "vitest";
import {
  initialOnboarding,
  LOCAL_LLM_RAM,
  modelsSetup,
  parseOnboardingView,
  planProvider,
  showOnboarding,
} from "../../src/app/onboarding.js";

describe("initialOnboarding", () => {
  it("shows it on a real first launch only", () => {
    expect(initialOnboarding(undefined, { hadConfig: false, hasMeetings: false })).toBe("pending");
  });
  it("never surprises people already using the app", () => {
    // config.json is written on every first launch (llm.provider), so it marks an existing install.
    expect(initialOnboarding(undefined, { hadConfig: true, hasMeetings: false })).toBe("done");
    expect(initialOnboarding(undefined, { hadConfig: false, hasMeetings: true })).toBe("done");
  });
  it("keeps the saved answer: quitting halfway shows it again, finishing never", () => {
    expect(initialOnboarding("pending", { hadConfig: true, hasMeetings: true })).toBe("pending");
    expect(initialOnboarding("done", { hadConfig: false, hasMeetings: false })).toBe("done");
    expect(initialOnboarding("bogus", { hadConfig: false, hasMeetings: false })).toBe("pending");
  });
});

describe("showOnboarding", () => {
  it("follows the saved value in a normal run", () => {
    expect(showOnboarding("pending", { isolated: false, forced: false })).toBe(true);
    expect(showOnboarding("done", { isolated: false, forced: false })).toBe(false);
  });
  it("stays out of dev runs unless asked for", () => {
    expect(showOnboarding("pending", { isolated: true, forced: false })).toBe(false);
    expect(showOnboarding("done", { isolated: true, forced: true })).toBe(true);
    expect(showOnboarding("done", { isolated: false, forced: true })).toBe(true);
  });
});

describe("parseOnboardingView", () => {
  it("reads the screenshot view", () => {
    expect(parseOnboardingView("onboarding")).toBe(0);
    expect(parseOnboardingView("onboarding:1")).toBe(0);
    expect(parseOnboardingView("onboarding:3")).toBe(2);
    expect(parseOnboardingView("onboarding:models")).toBe(1);
    expect(parseOnboardingView("onboarding:permissions")).toBe(2);
    expect(parseOnboardingView("onboarding:you")).toBe(3);
    expect(parseOnboardingView("onboarding:bogus")).toBe(0); // unknown step
    expect(parseOnboardingView("onboarding:9")).toBe(0);
  });
  it("is null for other views", () => {
    expect(parseOnboardingView("settings")).toBeNull();
    expect(parseOnboardingView("")).toBeNull();
    expect(parseOnboardingView("onboardingx")).toBeNull();
  });
});

describe("modelsSetup", () => {
  const GB = 1e9;
  const setup = (o: Partial<Parameters<typeof modelsSetup>[0]> = {}) =>
    modelsSetup({
      totalRam: 16 * 2 ** 30,
      freeDisk: 100 * GB,
      diskMargin: 0.5 * GB,
      bytes: { base: 0.03 * GB, speech: 3.1 * GB, text: 5.7 * GB },
      textModel: { name: "Qwen", ramBytes: 7.3 * GB },
      downloading: false,
      settled: false,
      speech: "whisper-local",
      service: null,
      sonioxKey: false,
      noOwnSpeech: false,
      claudeFound: false,
      ...o,
    });

  it("proposes everything on this computer when the memory is enough for the local LLM", () => {
    expect(setup()).toMatchObject({ state: "ask", plan: "all" });
    expect(setup({ totalRam: LOCAL_LLM_RAM }).plan).toBe("all");
  });
  it("leaves the local LLM out on an 8 or 12 GB computer, unless it is here already", () => {
    expect(setup({ totalRam: 8 * 2 ** 30 }).plan).toBe("speech");
    expect(setup({ totalRam: 12 * 2 ** 30 }).plan).toBe("speech");
    expect(setup({ totalRam: 8 * 2 ** 30, bytes: { base: 0, speech: 3.1 * GB, text: 0 } }).plan).toBe("all");
  });
  it("says how much there is disk space for, the margin left out", () => {
    expect(setup({ freeDisk: 6 * GB }).room).toBeCloseTo(5.5 * GB);
    expect(setup({ freeDisk: 0 }).room).toBe(0);
    expect(setup({ freeDisk: null }).room).toBeNull(); // unknown: the download checks again
  });
  it("asks nothing while the models download or when all is set", () => {
    expect(setup({ downloading: true, settled: true }).state).toBe("downloading");
    expect(setup({ settled: true }).state).toBe("ready");
  });
  it("writes a provider only for a plan that names who summarizes", () => {
    expect(planProvider("all", "local")).toBe("local");
    expect(planProvider("speech", "local")).toBeNull();
    expect(planProvider("speech", "cloud")).toBe("local");
    expect(planProvider("claude-code", "local")).toBe("claude-code");
    expect(planProvider("cloud", "local")).toBe("cloud");
  });
});
