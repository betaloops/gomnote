/**
 * API keys of the cloud services: the dialog that asks for one, and what the AI models pane says about them.
 * Choosing a cloud model without a key opens the dialog; the model in use stays until the typed key was checked
 * and saved (main's connectKey), and stays for good when the dialog is closed.
 */
import { $, B, S } from "./state.js";
import { html, setHtml } from "./html.js";
import { ICON, tr } from "./ui.js";

export const keyOf = (s: AiSettings, k: KeyOwner) => (k === "soniox" ? s.asr.sonioxKey : s.apis[k].key);

export const ownerName = (k: KeyOwner): string => (k === "soniox" ? "Soniox" : (S.settings?.apis[k].name ?? k));

/** The model the task of this service runs on now; "" when that one has no key either (nothing to fall back on). */
function modelInUse(k: KeyOwner): string {
  const s = S.settings;
  const m = S.models;
  if (!s || !m) return "";
  if (k === "soniox") return s.asr.engine === "whisper-local" ? m.whisper.name : s.asr.engine === "soniox" ? "" : (S.st?.asr.name ?? "");
  const p = s.provider;
  if (p === "anthropic" || p === "openai") return s.apis[p].key.source ? s.apis[p].model : "";
  return m.llm.name;
}

/** `choice`: the model to switch to once the key works (actions.ts chooseAi); null = only add or replace the key. */
export function openKeyDialog(owner: KeyOwner, choice: string | null): void {
  const s = S.settings;
  const d = $<HTMLDialogElement>("#keyDialog");
  if (!s || !d) return;
  S.keyDlg = { owner, choice };
  const name = ownerName(owner);
  const current = choice ? modelInUse(owner) : "";
  const model = !choice ? "" : owner === "soniox" ? name : choice.split(":").slice(2).join(":");
  const example = owner === "anthropic" ? "sk-ant-…" : owner === "openai" ? "sk-…" : tr("Paste the API key");
  setHtml(
    d,
    html`<h2 id="keyTitle">${tr("{name} API key", { name })}</h2>
    <p>${model ? tr("{model} runs in the cloud and needs your own {name} API key.", { model, name }) : tr("The key is checked with {name} before it is saved.", { name })}</p>
    <input id="keyInput" class="input key-input" type="password" aria-label="${tr("{name} API key", { name })}" aria-describedby="keyError" placeholder="${example}" autocomplete="off" spellcheck="false">
    <p id="keyError" class="dlg-error" role="alert" hidden></p>
    <small>${tr("Stored encrypted by the operating system, used only on this computer. Get a key at {site}.", {
      site: owner === "soniox" ? "console.soniox.com" : s.apis[owner].console,
    })}</small>
    <div class="dlg-warn">${ICON.info}<span>${
      owner === "soniox"
        ? tr("Meeting audio will be sent to Soniox, and Soniox bills you for what you use.")
        : tr("The transcript and “My notes” will be sent to {name}, and {name} bills you for what you use.", { name })
    }${current ? html` <b>${tr("Without a key, {model} stays in use.", { model: current })}</b>` : ""}</span></div>
    <div class="dlg-foot"><button class="btn big" data-action="closeKey">${current ? tr("Keep {model}", { model: current }) : tr("Cancel")}</button>
    <button class="btn big primary" id="keySubmit" data-action="connectKey">${choice ? tr("Check and use") : tr("Check and save")}</button></div>`,
  );
  d.setAttribute("aria-labelledby", "keyTitle");
  if (!d.open) d.showModal();
  $<HTMLInputElement>("#keyInput")?.focus();
}

export function closeKeyDialog(): void {
  $<HTMLDialogElement>("#keyDialog")?.close();
}

/** The typed key: checked and saved by main. Returns the model to switch to; null = refused, or the dialog was closed. */
export async function connectKey(): Promise<{ choice: string | null } | null> {
  const dlg = S.keyDlg;
  const input = $<HTMLInputElement>("#keyInput");
  const submit = $<HTMLButtonElement>("#keySubmit");
  const error = $("#keyError");
  if (!dlg || !input || !submit || !error || submit.disabled) return null;
  if (!input.value.trim()) {
    input.focus();
    return null;
  }
  const label = submit.textContent;
  submit.disabled = true;
  submit.textContent = tr("Checking…");
  error.hidden = true;
  let failed: string | null = null;
  try {
    const r = await B.connectKey(dlg.owner, input.value);
    S.settings = r.settings;
    if (!r.ok) failed = r.error ?? tr("The key does not work.");
  } catch (e) {
    failed = (e as Error).message;
  }
  if (failed === null) S.keyStatus[dlg.owner] = { kind: "ok", text: tr("The key works.") };
  // Closed while checking: the user backed out of the switch (a key that works is kept, the list shows it).
  if (S.keyDlg !== dlg) return failed === null ? { choice: null } : null;
  if (failed !== null) {
    submit.disabled = false;
    submit.textContent = label;
    error.textContent = failed;
    error.hidden = false;
    input.focus();
    input.select();
    return null;
  }
  closeKeyDialog();
  return { choice: dlg.choice };
}

/** Question before a key is removed: what happens when its model is the one in use. */
export function removeKeyText(k: KeyOwner): string {
  const name = ownerName(k);
  const s = S.settings;
  const used = k === "soniox" ? s?.asr.engine === "soniox" : s?.provider === k;
  const local = k === "soniox" ? S.models?.whisper.name : S.models?.llm.name;
  return used
    ? tr("Remove the {name} API key? It is in use now: the app goes back to {model} on this computer.", { name, model: local ?? "" })
    : tr("Remove the {name} API key?", { name });
}

/** DOM listeners and setup of this module; app.ts calls it once, in order. */
export function installKeyDialog(): void {
  // Also Esc. The typed key does not stay in the page.
  $("#keyDialog")?.addEventListener("close", () => {
    const d = $<HTMLDialogElement>("#keyDialog")!;
    if (d.open) return; // opened again already
    S.keyDlg = null;
    setHtml(d, "");
  });
}
