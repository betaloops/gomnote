/**
 * Errors the app recognises by type (instanceof), not by message: messages are translated
 * (core/i18n) and change with the UI language.
 */
import { lang, t as tr } from "./i18n/index.js";

/** A data file that is not valid JSON or does not match its schema; `issues`: "field.path: problem". */
export class DataFileError extends Error {
  constructor(
    readonly file: string,
    readonly issues: string[],
  ) {
    super(`${file}: ${issues.slice(0, 5).join("; ")}${issues.length > 5 ? ` (+${issues.length - 5})` : ""}`);
    this.name = "DataFileError";
  }
}

/** An HTTP API answered with an error status (LLM providers, Soniox). 429 and 5xx are worth retrying; others are not. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The project's server names what went wrong. */
    readonly code?: string,
  ) {
    super(message);
  }
}

/** The local LLM runs too slowly to finish (adapters/llm/llama-local/rate.ts): the Mac is overloaded. */
export class SlowLlmError extends Error {
  constructor(
    readonly phase: "prompt" | "generation",
    readonly tokPerSec: number,
    readonly floor: number,
  ) {
    const rate = lang() === "vi" ? tokPerSec.toFixed(1).replace(".", ",") : tokPerSec.toFixed(1);
    super(
      phase === "prompt"
        ? tr(
            "This computer is overloaded: the local LLM reads the prompt at only ~{rate} tokens/s (needs ≥ {floor}). Usually RAM is short (swapping) or another app is using the CPU/GPU. Close some heavy apps, then recreate the notes.",
            { rate, floor },
          )
        : tr(
            "This computer is overloaded: the local LLM writes only ~{rate} tokens/s (needs ≥ {floor}). Usually RAM is short (swapping) or another app is using the CPU/GPU. Close some heavy apps, then recreate the notes.",
            { rate, floor },
          ),
    );
  }
}

/** Not enough free memory to load a model, with the numbers (adapters/models/ram.ts). Never negotiated. */
export class RamError extends Error {
  override name = "RamError";
}

/** The term is already in that glossary tag (app/term-queue.ts treats it as done). */
export class TermExistsError extends Error {}
