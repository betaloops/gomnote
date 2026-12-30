/**
 * Settings → AI models: the cards of the cloud services, under the task they work for (ai-models.ts). A card is there when
 * the service is connected or was just chosen; the app never lists services nobody asked for. Choosing one does not ask for
 * its key: until it is connected the model on this computer does the work (main's AiSettingsService.standIn).
 * Two kinds: a service that takes an API key, and Claude, the user's own plan through the Claude Code on this computer.
 */
import { $, B, S } from "./state.js";
import { html, type Html } from "./html.js";
import { ICON, tr } from "./ui.js";
import { renderMain } from "./shell.js";

/** "claude-code" has no key: it is there or not. */
export type CardOwner = KeyOwner | "claude-code";

const keyOf = (s: AiSettings, k: KeyOwner) => (k === "soniox" ? s.asr.sonioxKey : s.apis[k].key);

/** The company the key and the text go to. */
const nameOf = (s: AiSettings, k: KeyOwner): string => (k === "soniox" ? "Soniox" : s.apis[k].name);

/** What the menu and the card call it: "Anthropic API" beside "Claude", both from the same company. */
export const serviceName = (s: AiSettings, k: CardOwner): string =>
  k === "claude-code" ? "Claude" : k === "soniox" ? nameOf(s, k) : `${nameOf(s, k)} API`;

/** Chosen for its task. */
const isChosen = (s: AiSettings, k: CardOwner): boolean => (k === "soniox" ? s.asr.engine === "soniox" : s.provider === k);

export const isConnected = (s: AiSettings, k: CardOwner): boolean => (k === "claude-code" ? !!s.claudeCode.command : !!keyOf(s, k).source);

/** The first letter of a service in a small tile: no logos of other companies in the app. Green = it can be used right now. */
export function tile(name: string, ready: boolean): Html {
  const state = ready ? tr("You can use it now") : tr("Not set up yet");
  return html`<i class="ai-tile${ready ? " ready" : ""}" role="img" aria-label="${state}" title="${state}">${name.slice(0, 1)}</i>`;
}

const isOpen = (s: AiSettings, k: CardOwner): boolean => S.aiCards[k] ?? (isChosen(s, k) && !isConnected(s, k));

/** Claude only while it is chosen: Claude Code being on this computer does not mean the user wants it here. */
export function serviceCards(s: AiSettings, owners: CardOwner[]): Html {
  return html`${owners.filter((k) => isChosen(s, k) || (k !== "claude-code" && isConnected(s, k))).map((k) => card(s, k))}`;
}

function card(s: AiSettings, k: CardOwner): Html {
  const open = isOpen(s, k);
  const name = serviceName(s, k);
  const on = isConnected(s, k);
  const claude = k === "claude-code";
  // Found is all we know of Claude Code: whether it is signed in shows when it runs.
  const state = claude ? (on ? tr("Claude Code found") : tr("No Claude Code yet")) : on ? tr("Connected") : tr("No key yet");
  const sent =
    k === "soniox"
      ? tr("Meeting audio is sent to Soniox for transcription and deleted there right after.")
      : tr("The transcript and “My notes” are sent to {name}.", { name: nameOf(s, claude ? "anthropic" : k) });
  return html`<div class="ai-card">
    <button class="ai-card-head" id="card-${k}" data-action="aiCard" data-k="${k}" aria-expanded="${open}">${tile(name, on)}<b>${name}</b><span class="ai-badge${on ? "" : " no"}">${on ? ICON.check : ""}${state}</span>${ICON.caret}</button>
    ${open ? html`${claude ? claudeWay(s) : keyWay(s, k)}<p class="ai-fine">${sent}${claude ? "" : ` ${tr("The key is encrypted and stays on this computer.")}`}</p>` : ""}
  </div>`;
}

const btn = (action: string, label: string, o: { k?: string; primary?: boolean; off?: boolean } = {}) =>
  html`<button class="btn big${o.primary ? " primary" : ""}" data-action="${action}" data-k="${o.k ?? ""}"${o.off ? " disabled" : ""}>${label}</button>`;

function way(title: string, body: Html, acts: Html | ""): Html {
  return html`<div class="ai-way"><div class="ai-way-body"><b>${title}</b>${body}</div>${acts ? html`<div class="ai-way-acts">${acts}</div>` : ""}</div>`;
}

function claudeWay(s: AiSettings): Html {
  const found = !!s.claudeCode.command;
  const st = S.claudeStatus;
  return way(
    tr("Your Claude plan, through Claude Code"),
    html`<p>${
      found
        ? tr("Uses the Claude Code on this computer and the account signed in there. Counts toward the usage limits of your Claude plan.")
        : tr("Claude Code is not found on this computer. Install it, sign in, then click “Look again”.")
    }</p>${st ? html`<p class="ai-msg ${st.kind}" role="status">${st.text}</p>` : ""}`,
    found ? "" : html`${btn("openClaudeCodeSetup", tr("How to install"))}${btn("aiClaudeFind", tr("Look again"))}`,
  );
}

function keyWay(s: AiSettings, k: KeyOwner): Html {
  const key = keyOf(s, k);
  const name = nameOf(s, k);
  const st = S.keyStatus[k];
  const title = tr("API key");
  if (key.source && !S.keyEdit[k]) {
    const hint = key.hint ?? "";
    return way(
      title,
      html`<p>${st?.kind === "ok" ? tr("Key {hint} works.", { hint }) : tr("Key {hint}", { hint })}${key.source === "env" ? ` · ${tr("From an environment variable")}` : ""}</p>
      ${st && st.kind !== "ok" ? html`<p class="ai-msg ${st.kind}" role="status">${st.text}</p>` : ""}`,
      html`${btn("aiKeyEdit", tr("Replace key"), { k })}${key.source === "app" ? btn("aiKeyRemove", tr("Remove"), { k }) : ""}`,
    );
  }
  const example = k === "anthropic" ? "sk-ant-…" : k === "openai" ? "sk-…" : tr("Paste the API key");
  const site = k === "soniox" ? "console.soniox.com" : s.apis[k].console;
  const [before = "", after = ""] = tr("Get a key at {site}, then paste it here.").split("{site}");
  const busy = st?.kind === "busy";
  return way(
    title,
    html`<p>${before}<button class="link" data-action="aiKeySite" data-k="${k}">${site}</button>${after} ${tr("{name} bills you for what you use.", { name })}</p>
    <div class="ai-key"><input id="key-${k}" data-key="${k}" class="input key-input" type="password" aria-label="${tr("{name} API key", { name })}" aria-describedby="keyMsg-${k}" placeholder="${example}" autocomplete="off" spellcheck="false"${busy ? " disabled" : ""}>
    ${btn("aiKeyGo", tr("Paste"), { k, primary: true, off: busy })}${S.keyEdit[k] ? btn("aiKeyKeep", tr("Cancel"), { k }) : ""}</div>
    <p class="ai-msg${st ? ` ${st.kind}` : ""}" id="keyMsg-${k}" role="status">${st?.text ?? ""}</p>`,
    "",
  );
}

// ───────────────────────── actions ─────────────────────────

/** The typed key, or with an empty field the one in the clipboard: checked with the service, saved when it works. */
export async function submitKey(k: KeyOwner): Promise<void> {
  const s = S.settings;
  if (!s || S.keyStatus[k]?.kind === "busy") return;
  const typed = $<HTMLInputElement>(`#key-${k}`)?.value.trim() ?? "";
  S.keyStatus[k] = { kind: "busy", text: tr("Checking the key with {name}…", { name: nameOf(s, k) }) };
  renderMain();
  try {
    const r = typed ? await B.connectKey(k, typed) : await B.pasteKey(k);
    S.settings = r.settings;
    S.keyStatus[k] = r.ok ? { kind: "ok", text: "" } : { kind: "bad", text: r.error ?? tr("The key does not work.") };
    if (r.ok) {
      delete S.keyEdit[k];
      S.aiCards[k] = true; // stays open: what was typed worked
    }
  } catch (e) {
    S.keyStatus[k] = { kind: "bad", text: (e as Error).message };
  }
  renderMain();
  if (S.keyStatus[k]?.kind === "bad") {
    const f = $<HTMLInputElement>(`#key-${k}`);
    f?.focus();
    f?.select();
  }
}

/** The key there is, asked for when its card is opened. */
async function checkKey(k: KeyOwner): Promise<void> {
  const s = S.settings;
  if (!s || !keyOf(s, k).source || S.keyStatus[k]) return;
  S.keyStatus[k] = { kind: "busy", text: tr("Checking the key with {name}…", { name: nameOf(s, k) }) };
  renderMain();
  try {
    const r = k === "soniox" ? await B.testSonioxKey() : await B.testKey(k);
    S.keyStatus[k] = r.ok ? { kind: "ok", text: "" } : { kind: "bad", text: r.error ?? tr("The key does not work.") };
  } catch (e) {
    S.keyStatus[k] = { kind: "bad", text: (e as Error).message };
  }
  renderMain();
}

export async function toggleCard(k: CardOwner): Promise<void> {
  const s = S.settings;
  if (!s) return;
  const open = !isOpen(s, k);
  S.aiCards[k] = open;
  if (k === "claude-code") {
    S.claudeStatus = null;
    return renderMain();
  }
  if (!open) {
    delete S.keyEdit[k];
    delete S.keyStatus[k];
  }
  renderMain();
  if (open) await checkKey(k);
}

export function editKey(k: KeyOwner, on: boolean): void {
  if (on) S.keyEdit[k] = true;
  else delete S.keyEdit[k];
  delete S.keyStatus[k];
  renderMain();
  if (on) $<HTMLInputElement>(`#key-${k}`)?.focus();
}

export async function removeKey(k: KeyOwner): Promise<void> {
  const s = S.settings;
  if (!s || !confirm(tr("Remove the {name} API key?", { name: nameOf(s, k) }))) return;
  const r = k === "soniox" ? await B.setSonioxKey(null) : await B.setKey(k, null);
  S.settings = r.settings;
  if (r.ok) delete S.keyStatus[k];
  else S.keyStatus[k] = { kind: "bad", text: r.error ?? tr("Could not save.") };
  S.aiCards[k] = true;
  renderMain();
}

/** "Look again" after installing it. */
export async function findClaude(): Promise<void> {
  S.settings = await B.getSettings();
  S.claudeStatus = S.settings.claudeCode.command ? null : { kind: "bad", text: tr("Still not found.") };
  renderMain();
}

/** The button beside the field: "Paste" while it is empty. */
export function keyTyped(f: HTMLInputElement): void {
  const b = document.querySelector<HTMLElement>(`button[data-action="aiKeyGo"][data-k="${f.dataset.key}"]`);
  if (b) b.textContent = f.value.trim() ? tr("Check and save") : tr("Paste");
}
