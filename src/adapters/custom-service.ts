/** What a "Custom" service (core/custom.ts) offers, asked before anything of a meeting is sent there. */
import type { OwnKind } from "../core/cloud.js";
import { HttpError } from "../core/errors.js";
import { listModels } from "./llm/openai/openai.js";

const TIMEOUT_MS = 15_000;

/** Services list all their models together; the names of those that transcribe follow a few families. */
const SPEECH_NAME = /whisper|transcri|voxtral|parakeet|canary|scribe|(^|[^a-z])(stt|asr)([^a-z]|$)/i;

const auth = (key: string): Record<string, string> => (key ? { Authorization: `Bearer ${key}` } : {});

/**
 * OpenRouter leaves speech models out of /models and has a list of its own, which says what each can answer: only those that give
 * times are offered (a transcript needs them; any other name can still be typed). null = the service has no such list.
 */
async function speechList(baseUrl: string, key: string): Promise<string[] | null> {
  try {
    const r = await fetch(`${baseUrl}/audio/transcriptions/models`, { headers: auth(key), signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!r.ok) return null;
    const { data } = (await r.json()) as {
      data?: { id: string; output_modalities?: { supported_parameters?: { response_format?: { values?: string[] } } }[] }[];
    };
    return (
      data
        ?.filter((m) => {
          const formats = m.output_modalities?.flatMap?.((o) => o.supported_parameters?.response_format?.values ?? []) ?? [];
          return !formats.length || formats.includes("verbose_json");
        })
        .map((m) => m.id) ?? null
    );
  } catch {
    return null;
  }
}

/**
 * The models the service lists for this kind of work. Not all have a list: then an empty request tells whether the address is right
 * at all (it costs nothing, no model is named).
 */
export async function customModels(kind: OwnKind, baseUrl: string, key: string): Promise<string[]> {
  const speech = kind === "speech" ? await speechList(baseUrl, key) : null;
  if (speech) return speech;
  try {
    const all = await listModels(baseUrl, key);
    return kind === "text" ? all : all.filter((m) => SPEECH_NAME.test(m));
  } catch (e) {
    if (!(e instanceof HttpError && [404, 405, 501].includes(e.status))) throw e;
    const r = await fetch(`${baseUrl}/${kind === "text" ? "chat/completions" : "audio/transcriptions"}`, {
      method: "POST",
      headers: { ...(kind === "text" && { "content-type": "application/json" }), ...auth(key) },
      body: kind === "text" ? "{}" : new FormData(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (r.ok || [400, 415, 422].includes(r.status)) return [];
    throw r.status === 404 ? e : new HttpError(r.status, `HTTP ${r.status}`);
  }
}
