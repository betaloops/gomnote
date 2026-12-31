/**
 * What went wrong with the project's own models, in the user's words. The server says a code, never which company was behind it.
 * A FinalError would come back the same on another try; an HttpError may not.
 */
import { APP } from "../../core/app.js";
import { HttpError } from "../../core/errors.js";
import { t as tr } from "../../core/i18n/index.js";

export class FinalError extends Error {}

/** `model`: its shown name. `tooLong`: what 413 means here. */
export function cloudFailure(status: number, code: string, o: { model: string; tooLong: string }): Error {
  const name = APP.name;
  if (code === "feature_required") return new FinalError(tr("your account does not include {name} AI (Pro)", { name }));
  if (status === 401) return new FinalError(tr("you are signed out of your {name} account", { name }));
  if (code === "model_unavailable") return new FinalError(tr("{name} no longer offers the model {model}", { name, model: o.model }));
  // The amount for the month or the day is used up, of this account or of all: later attempts say the same.
  if (code === "quota_exceeded")
    return new FinalError(tr("your account has reached this month's limit of {name} AI; it works again next month", { name }));
  if (code === "daily_quota_exceeded")
    return new FinalError(tr("your account has reached today's limit of {name} AI; it works again tomorrow", { name }));
  if (code === "llm_paused") return new FinalError(tr("{name} AI is paused for everyone until next month", { name }));
  if (code === "too_large") return new FinalError(o.tooLong);
  if (code === "offline") return new HttpError(status, tr("could not reach {name}", { name }));
  const text = `${name}: ${tr("the model did not answer")} (${code || `HTTP ${status}`})`;
  // Our account at the company behind it: nothing a second later changes that.
  if (code === "speech_unavailable") return new FinalError(text);
  return status === 429 || status >= 500 ? new HttpError(status, text) : new FinalError(text);
}
