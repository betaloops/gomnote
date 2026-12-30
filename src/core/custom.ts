/**
 * "Custom" in Settings → AI models: a service the user gives the address of, any with an OpenAI-compatible API. One for text
 * (config llm.custom), one for speech (config asr.cloud); often the same service. Keys: secrets.json, then the CLI's environment.
 */
import { APP } from "./app.js";
import type { OwnKind } from "./cloud.js";

/**
 * `keyEnv` ends in _API_KEY on purpose: Claude Code never gets such a variable (claude-code.ts). `keyField`: in secrets.json.
 * Two keys even when the service is the same: each stays with the address it was given for.
 */
export const CUSTOM: Record<OwnKind, { keyEnv: string; keyField: string }> = {
  text: { keyEnv: `${APP.envPrefix}_CUSTOM_API_KEY`, keyField: "customApiKey" },
  speech: { keyEnv: `${APP.envPrefix}_CUSTOM_SPEECH_API_KEY`, keyField: "customSpeechApiKey" },
};

/** What the service is called everywhere: "openrouter.ai", "localhost:11434"; "" = no address yet. */
export const customHost = (baseUrl: string): string => (URL.canParse(baseUrl) ? new URL(baseUrl).host.replace(/^(api|www)\./, "") : "");

function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    return "";
  }
}

/** The service runs on this computer: it shares the memory with our models, and nothing leaves the machine. */
export function onThisComputer(baseUrl: string): boolean {
  const h = hostOf(baseUrl);
  return h === "localhost" || h === "::1" || /^127(\.\d{1,3}){3}$/.test(h);
}

/** This computer or the local network: the only places plain http may go to. */
export function onLocalNetwork(baseUrl: string): boolean {
  const h = hostOf(baseUrl);
  return (
    onThisComputer(baseUrl) ||
    h.endsWith(".local") ||
    /^(10(\.\d{1,3}){3}|192\.168(\.\d{1,3}){2}|172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2})$/.test(h)
  );
}
