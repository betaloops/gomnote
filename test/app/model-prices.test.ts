import { describe, expect, it } from "vitest";
import { API_PROVIDER_IDS, API_PROVIDERS } from "../../src/adapters/llm/apis.js";
import { llmCostPerHour, sonioxCostPerHour } from "../../src/app/model-prices.js";
import { loadConfig } from "../../src/core/config.js";

describe("cost estimate", () => {
  const cfg = () => structuredClone(loadConfig());

  it("every model the app suggests has a price", () => {
    for (const p of API_PROVIDER_IDS) for (const m of API_PROVIDERS[p].suggested) expect(llmCostPerHour(cfg(), p, m), m).toBeGreaterThan(0);
  });

  it("80k tokens in + 20k out at list price, rounded", () => {
    expect(llmCostPerHour(cfg(), "anthropic", "claude-sonnet-5-5")).toBe(0.35);
    expect(llmCostPerHour(cfg(), "anthropic", "claude-opus-5-6")).toBe(0.7);
    expect(llmCostPerHour(cfg(), "openai", "gpt-6-luna")).toBe(0.02);
    expect(llmCostPerHour(cfg(), "openai", "gpt-6.2-astra")).toBe(1.45);
  });

  it("a dated snapshot costs what its model costs; other models and other servers have no estimate", () => {
    expect(llmCostPerHour(cfg(), "anthropic", "claude-opus-5-5-20261001")).toBe(0.7);
    expect(llmCostPerHour(cfg(), "openai", "gpt-6.2-sol-2026-10-01")).toBe(0.35);
    expect(llmCostPerHour(cfg(), "openai", "gpt-6.2-sol-mini")).toBeUndefined();
    const c = cfg();
    c.llm.openai.baseUrl = "http://127.0.0.1:1234/v1";
    expect(llmCostPerHour(c, "openai", "gpt-6.2-sol")).toBeUndefined();
  });

  it("Soniox real-time: one to two streams; async: one price", () => {
    const c = cfg();
    c.asr.soniox.realtime = true;
    expect(sonioxCostPerHour(c)).toEqual({ from: 0.12, to: 0.24 });
    c.asr.soniox.realtime = false;
    expect(sonioxCostPerHour(c)).toEqual({ from: 0.1, to: 0.1 });
  });
});
