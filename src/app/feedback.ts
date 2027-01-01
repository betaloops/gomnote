/**
 * "Send feedback…" (docs/design/app.md "Feedback"): what the user wrote goes to the project's server, with or without an account.
 * Only on a click, and only what the dialog names: nothing about meetings, no log.
 */
import { randomUUID } from "node:crypto";
import { FEEDBACK_TEXT_MAX, type CloudClient, type Feedback } from "../core/cloud.js";
import { HttpError } from "../core/errors.js";
import { t } from "../core/i18n/index.js";

export type FeedbackDraft = Pick<Feedback, "kind" | "text" | "email">;

/** The server checks the same. */
const EMAIL = /^[^\s@]+@[^\s@]+$/;

export interface FeedbackDeps {
  client: Pick<CloudClient, "sendFeedback">;
  /** This build and computer, as the dialog shows them. */
  about: () => Pick<Feedback, "app" | "os" | "lang">;
  log: (m: string) => void;
}

export class FeedbackService {
  /** The last one that failed. It may have arrived all the same: unchanged, it goes again under the same id and is kept once. */
  private failed: Feedback | null = null;

  constructor(private readonly d: FeedbackDeps) {}

  /** null = sent; otherwise what to tell the user. */
  async send(draft: FeedbackDraft): Promise<string | null> {
    const f = { kind: draft.kind, text: draft.text.trim(), email: draft.email.trim() };
    if (!f.text) return t("Write something first.");
    if (f.text.length > FEEDBACK_TEXT_MAX) return t("That is too long: {n} characters at most.", { n: FEEDBACK_TEXT_MAX });
    if (f.email && !EMAIL.test(f.email)) return t("This email address does not look right.");
    const was = this.failed;
    const again = was && was.kind === f.kind && was.text === f.text && was.email === f.email;
    const sent: Feedback = again ? was : { id: randomUUID(), ...f, ...this.d.about() };
    try {
      await this.d.client.sendFeedback(sent);
      this.failed = null;
      return null;
    } catch (e) {
      this.failed = sent;
      this.d.log(`feedback: not sent: ${(e as Error).message}`);
      return e instanceof HttpError && e.status === 429
        ? t("Our server is getting too much feedback right now. Try again later.")
        : t("Could not send. Check your connection and try again.");
    }
  }
}
