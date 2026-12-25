/**
 * The profile button at the bottom of the sidebar and the card it opens: who is using the app, their plan, and the ways into
 * Settings. Email, plan and sign-in only in builds with a server (docs/design/pro.md); without one it is the name alone.
 */
import { $, S } from "./state.js";
import { EMPTY, html, setHtml, type Html } from "./html.js";
import { closeMenu, showMenu } from "./actions.js";
import { featureText } from "./lock.js";
import { renderSideSync } from "./sync.js";
import { ICON, downloadTitle, etaText, initials, tr } from "./ui.js";

const button = () => $<HTMLButtonElement>("#profileBtn")!;
const isOpen = () => button().getAttribute("aria-expanded") === "true";

const email = () => (S.st?.account?.state === "signed-in" ? S.st.account.email : "");
/** The name in the profile, else the account's email, else a neutral label. */
const who = () => S.st?.profileName || email() || tr("Your profile");

function avatar(): Html {
  const name = S.st?.profileName || email();
  return html`${name ? initials(name) : ICON.voice}`;
}

/** The summary model in use, as one short line. */
function llmText(): string {
  const llm = S.st?.llm;
  if (!llm || llm.kind === "none") return tr("No AI summary model");
  if (llm.kind === "local") return tr("{model} · on-device", { model: llm.label });
  if (llm.kind === "claude-code") return `${llm.label.replace(/^claude-code:/, "")} · Claude Code`;
  if (llm.kind === "cloud") return `${llm.label.replace(/^[^:]*:/, "")} · ${featureText("llm").name}`;
  return `${llm.label} · API`;
}

/** Text only: the server sends features, not a plan. What a feature may do is still asked of `S.st.features` one by one. */
function plan(): { state: FeatureState; ids: FeatureId[] } | null {
  const all = Object.entries(S.st?.features ?? {}) as [FeatureId, FeatureState][];
  const state = (["available", "expired", "locked"] as const).find((s) => all.some(([, x]) => x === s));
  return state ? { state, ids: all.filter(([, x]) => x === state).map(([id]) => id) } : null;
}

function planCard(): Html {
  const p = plan();
  if (!p) return EMPTY;
  const [title, sub] =
    p.state === "available"
      ? [tr("Pro plan"), p.ids.map((id) => featureText(id).name).join(", ")]
      : p.state === "expired"
        ? [tr("Pro plan has ended"), tr("Everything on this computer is still here")]
        : [tr("Free plan"), tr("Record and summarize")];
  const cta =
    p.state === "available"
      ? EMPTY
      : html`<button class="btn" data-action="openLock" data-k="${p.ids[0]}">${p.state === "expired" ? tr("Renew") : tr("Upgrade")}</button>`;
  return html`<div class="pm-plan ${p.state}"><span class="pm-text"><b>${title}</b><small>${sub}</small></span>${cta}</div>`;
}

function card(): Html {
  const a = S.st?.account;
  const d = S.st?.download;
  const pending = S.st?.termsPending ?? 0;
  const named = !!S.st?.profileName;
  const sub = !a
    ? tr("Only on this computer")
    : a.state === "signed-in"
      ? named
        ? a.email
        : tr("Signed in")
      : a.state === "signing-in"
        ? tr("Continue in your browser…")
        : tr("Not signed in");
  const item = (pane: string, icon: Html, label: string, end: Html = EMPTY) =>
    html`<button data-action="openPane" data-p="${pane}">${icon}<span class="pm-label">${label}</span>${end}</button>`;
  const model = d ? downloadTitle(d) : llmText();
  const bad = d ? d.state === "failed" : S.st?.llm.kind === "none";
  return html`<div class="pm">
    <div class="pm-head"><span class="avatar me">${avatar()}</span><span class="pm-text"><b title="${who()}">${who()}</b><small title="${sub}">${sub}</small></span></div>
    ${planCard()}
    ${item("profile", ICON.user, named ? tr("Edit profile") : tr("Add your name"))}
    ${item("prefs", ICON.gear, tr("Settings"), html`<kbd>${tr("⌘,")}</kbd>`)}
    ${item("models", ICON.chip, tr("AI models"), html`<span class="pm-end${bad ? " warn" : ""}" title="${model}">${model}</span>`)}
    ${pending ? item("terms", ICON.tag, tr("Suggested terms"), html`<span class="badge">${pending}</span>`) : ""}
    ${
      !a
        ? ""
        : a.state === "signed-in"
          ? html`<hr><button data-action="signOut">${ICON.exit}<span class="pm-label">${tr("Sign out")}</span></button>`
          : // The profile page says what signing in stores and replaces, before the button that does it.
            html`<hr>${item("profile", ICON.enter, tr("Sign in…"))}`
    }
  </div>`;
}

export function toggleProfileMenu(): void {
  if (isOpen()) {
    closeMenu();
    return;
  }
  $("#menu")!.dataset.for = "profileMenu";
  showMenu(button(), [card()], { above: true });
}

/** The button, the line of sync above it, and the card when it is open: app state changed. */
export function renderFoot(): void {
  renderSideSync();
  const st = S.st;
  const pending = st?.termsPending ?? 0;
  const badge = $("#footBadge")!;
  badge.hidden = !pending;
  badge.textContent = String(pending);
  badge.title = pending ? tr("{n} suggested terms waiting for review", { n: pending }) : "";
  setHtml($("#footAvatar")!, avatar());
  $("#footName")!.textContent = who();
  $("#footPro")!.hidden = plan()?.state !== "available";

  // Under the name: what the app is busy with or missing; otherwise the email.
  const f = $("#sideFoot")!;
  const d = st?.download;
  f.classList.toggle("warn", !st?.processing && (d ? d.state === "failed" : st?.llm.kind === "none"));
  // Creating notes outranks the downloads; those outrank the rest (no notes on this computer without the models).
  if (st?.processing) {
    f.textContent = st.queue.length ? tr("Creating notes · {n} waiting", { n: st.queue.length }) : tr("Creating notes");
  } else if (d) {
    const eta = etaText(d, true);
    setHtml(
      f,
      html`<span class="foot-line">${d.state === "downloading" ? tr("Models {pct}%", { pct: d.pct }) : downloadTitle(d)}${eta ? ` · ${eta}` : ""}</span><progress class="mini-bar${d.state === "downloading" ? "" : " idle"}" max="100" value="${d.pct}" aria-label="${downloadTitle(d)}"></progress>`,
    );
  } else f.textContent = st?.llm.kind !== "none" && st?.profileName && email() ? email() : llmText();

  f.title = f.textContent ?? ""; // the line is narrow

  if (!isOpen()) return;
  // Same place for the keyboard after the redraw.
  const m = $("#menu")!;
  const at = [...m.querySelectorAll("button")].indexOf(document.activeElement as HTMLButtonElement);
  setHtml(m, card());
  if (at >= 0) m.querySelectorAll("button")[at]?.focus();
}
