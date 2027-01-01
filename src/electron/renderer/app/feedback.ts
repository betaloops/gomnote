/**
 * "Send feedback…" in the profile card: a few words to us, sent to the project's server. What is typed stays when the dialog
 * is closed or sending fails, until it is sent or the app quits.
 */
import { $, B, S } from "./state.js";
import { html, setHtml } from "./html.js";
import { toast, tr } from "./ui.js";

/** core/cloud.ts FEEDBACK_TEXT_MAX; the renderer cannot import it. */
const TEXT_MAX = 4000;

const KINDS: Record<FeedbackKind, () => { label: string; hint: string }> = {
  bug: () => ({ label: tr("Problem"), hint: tr("What did you do, and what happened instead of what you expected?") }),
  idea: () => ({ label: tr("Idea"), hint: tr("What would you like to do that you cannot do now?") }),
  other: () => ({ label: tr("Other"), hint: tr("Anything you want to tell us.") }),
};

const dialog = () => $<HTMLDialogElement>("#feedbackDialog");
const textField = () => $<HTMLTextAreaElement>("#feedbackText");

export function openFeedback(): void {
  const d = dialog();
  const st = S.st;
  if (!d || !st?.account) return;
  const account = st.account.state === "signed-in" ? st.account.email : "";
  const f = (S.feedback ??= { kind: "bug", text: "", email: account });
  const kind = (k: FeedbackKind) =>
    html`<button type="button" role="radio" data-action="feedbackKind" data-k="${k}">${KINDS[k]().label}</button>`;
  setHtml(
    d,
    html`<h2 id="feedbackTitle">${tr("Send feedback")}</h2>
    <div class="segmented" role="radiogroup" aria-label="${tr("What is it about?")}">${kind("bug")}${kind("idea")}${kind("other")}</div>
    <textarea id="feedbackText" class="input about-input feedback-text" rows="6" maxlength="${TEXT_MAX}" aria-label="${tr("Your feedback")}">${f.text}</textarea>
    <label class="feedback-email"><span>${tr("Email, if you want an answer")}</span><input id="feedbackEmail" class="input" type="email" maxlength="254" value="${f.email}" placeholder="${tr("(optional)")}" spellcheck="false"></label>
    <p id="feedbackError" class="dlg-error" role="alert" hidden></p>
    <small>${tr("Sent along: {app} {version}, {system} and the language of the app. Nothing from your meetings, unless you write it here.", { app: st.appName, version: st.appVersion, system: st.system })} <button type="button" class="link" data-action="openPrivacyPage">${tr("Privacy")}</button></small>
    <div class="dlg-foot"><button class="btn big" data-action="closeFeedback">${tr("Cancel")}</button>
    <button class="btn big primary" id="feedbackSend" data-action="sendFeedback">${tr("Send")}</button></div>`,
  );
  d.setAttribute("aria-labelledby", "feedbackTitle");
  setFeedbackKind(f.kind);
  patchSend();
  if (!d.open) d.showModal();
  textField()?.focus();
}

export function setFeedbackKind(k: FeedbackKind): void {
  if (!S.feedback) return;
  S.feedback.kind = k;
  for (const b of dialog()?.querySelectorAll<HTMLElement>('[data-action="feedbackKind"]') ?? []) {
    const on = b.dataset.k === k;
    b.classList.toggle("on", on);
    b.setAttribute("aria-checked", String(on));
  }
  const text = textField();
  if (text) text.placeholder = KINDS[k]().hint;
}

export function closeFeedback(): void {
  dialog()?.close();
}

/** Nothing written = nothing to send. */
function patchSend(): void {
  const b = $<HTMLButtonElement>("#feedbackSend");
  if (b) b.disabled = !S.feedback?.text.trim();
}

export async function sendFeedback(): Promise<void> {
  const f = S.feedback;
  const button = $<HTMLButtonElement>("#feedbackSend");
  const error = $("#feedbackError");
  if (!f || !button || button.disabled || !error) return;
  button.disabled = true;
  error.hidden = true;
  const sent = { ...f };
  let problem: string | null;
  try {
    problem = (await B.sendFeedback(sent)).error ?? null;
  } catch (e) {
    problem = (e as Error).message;
  }
  // Closed and opened again meanwhile: the page is another one, the draft is the same.
  const here = button.isConnected && !!dialog()?.open;
  if (!problem) {
    // Typed on while it was on its way: that is still to send.
    if (S.feedback === f && f.text === sent.text) {
      S.feedback = null;
      closeFeedback();
    }
    toast(tr("Thank you. Your feedback has been sent."), 3500);
  } else if (here) {
    error.textContent = problem;
    error.hidden = false;
  } else toast(problem, 5000);
  patchSend();
}

/** DOM listeners and setup of this module; app.ts calls it once, in order. */
export function installFeedback(): void {
  const d = dialog();
  d?.addEventListener("input", (e) => {
    const t = e.target as HTMLInputElement;
    if (!S.feedback) return;
    if (t.id === "feedbackText") S.feedback.text = t.value;
    if (t.id === "feedbackEmail") S.feedback.email = t.value;
    patchSend();
  });
  d?.addEventListener("close", () => {
    if (!d.open) setHtml(d, "");
  });
}
