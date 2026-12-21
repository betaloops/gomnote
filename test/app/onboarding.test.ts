/** Onboarding (src/app/onboarding.ts): who sees it, which step a view names. */
import { describe, expect, it } from "vitest";
import { initialOnboarding, parseOnboardingView, showOnboarding } from "../../src/app/onboarding.js";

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
    expect(parseOnboardingView("onboarding:permissions")).toBe(1);
    expect(parseOnboardingView("onboarding:you")).toBe(2);
    expect(parseOnboardingView("onboarding:models")).toBe(0); // unknown step
    expect(parseOnboardingView("onboarding:9")).toBe(0);
  });
  it("is null for other views", () => {
    expect(parseOnboardingView("settings")).toBeNull();
    expect(parseOnboardingView("")).toBeNull();
    expect(parseOnboardingView("onboardingx")).toBeNull();
  });
});
