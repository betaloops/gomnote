/**
 * "Cost estimate" on Settings → AI models: what one hour of meeting costs with each cloud model.
 * List prices are copied by hand from the providers' pages (no price API exists): when changing one, check them all
 * and move PRICES_AS_OF. A model that is not here has no estimate. How the token counts were measured:
 * docs/design/models-ram.md "Cost estimate".
 */
import type { Config } from "../core/config.js";
import type { ApiProviderId } from "../adapters/llm/apis.js";

/** The day every price below was read; shown next to the estimates. */
export const PRICES_AS_OF = "2026-12-23";

/** USD per 1M tokens, standard tier, short prompts (every prompt of a meeting is below the long-prompt tiers). */
interface TokenPrice {
  input: number;
  output: number;
}

const PRICES: Record<ApiProviderId, Record<string, TokenPrice>> = {
  // https://platform.claude.com/docs/en/about-claude/pricing
  anthropic: {
    "claude-sonnet-5-5": { input: 2, output: 10 },
    "claude-opus-5-6": { input: 4, output: 20 },
    "claude-opus-5-5": { input: 4, output: 20 },
    "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  },
  // https://developers.openai.com/api/docs/pricing
  openai: {
    "gpt-6.2-astra": { input: 8, output: 40 },
    "gpt-6.2-sol": { input: 2, output: 10 },
    "gpt-6-luna": { input: 0.1, output: 0.5 },
  },
};

/** USD per hour of audio. https://soniox.com/pricing */
const SONIOX_PER_HOUR = { async: 0.1, realtime: 0.12 };

/** Tokens for one hour of meeting: proofreading + summary + term suggestions. Output includes thinking. */
export const TOKENS_PER_HOUR: TokenPrice = { input: 80_000, output: 20_000 };

const OFFICIAL_OPENAI = "https://api.openai.com/";

/** Steps of $0.05 from $0.10 up, else cents: the token counts are not more exact than that. */
function roundCost(usd: number): number {
  const steps = usd >= 0.1 ? 20 : 100;
  return Math.max(0.01, Math.round(usd * steps) / steps);
}

/** USD per hour of meeting, or undefined when the price is not known (another model, another server). */
export function llmCostPerHour(cfg: Config, p: ApiProviderId, model: string): number | undefined {
  if (p === "openai" && !`${cfg.llm.openai.baseUrl}/`.startsWith(OFFICIAL_OPENAI)) return undefined;
  // A dated snapshot costs the same as its model: "claude-x-20261001", "gpt-x-2026-10-01".
  const price = PRICES[p][model.replace(/-(\d{8}|\d{4}-\d{2}-\d{2})$/, "")];
  return price && roundCost((TOKENS_PER_HOUR.input * price.input + TOKENS_PER_HOUR.output * price.output) / 1e6);
}

/**
 * Soniox, USD per hour of meeting. Real-time bills each track while its stream is open: "them" the whole meeting,
 * "me" only while the user speaks (config rtIdleCloseMeSec), so from one stream to two. Async gets the speech only.
 */
export function sonioxCostPerHour(cfg: Config): { from: number; to: number } {
  const { async, realtime } = SONIOX_PER_HOUR;
  return cfg.asr.soniox.realtime ? { from: realtime, to: 2 * realtime } : { from: async, to: async };
}
