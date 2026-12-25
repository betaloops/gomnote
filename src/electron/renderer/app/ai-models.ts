/**
 * Settings → AI models. Two blocks, one per task, each the same way: the best suited models side by side, then
 * the other models in a list that opens below.
 *   1. Speech recognition: the meeting's language first (it decides which models are compared, main's model-picks.ts).
 *   2. Notes: what proofreads and summarizes, on this computer or through an API.
 * Then the API keys of the cloud services (always shown: who has one, who does not), what every recording needs, and
 * the disk space. Choosing a cloud model without a key asks for it (key-dialog.ts).
 * A choice is the same string everywhere (data-v, actions.ts chooseAi): `whisper:<ref>`, `soniox`, `local:<ref>`,
 * `api:<provider>:<model>`, `cc:<model>` (Claude Code), `cloud:<model>` (the project's own, for Pro).
 */
import { S } from "./state.js";
import type { Status } from "./state.js";
import { EMPTY, html, type Html } from "./html.js";
import { ICON, LOCALE, gb, pct, tr } from "./ui.js";
import { keyOf, ownerName } from "./key-dialog.js";
import { featureText, lockButton } from "./lock.js";

type Task = "asr" | "llm";

/** One model in the comparison: `cells` follow the row labels. */
interface Column {
  name: string;
  badge: string;
  recommended: boolean;
  blurb: string;
  on: boolean;
  cells: (Html | string)[];
  action: Html;
}

export function viewAiModels(): Html {
  const s = S.settings;
  const m = S.models;
  if (!s || !m) return EMPTY;
  return html`${speechSec(s, m)}${notesSec(s, m)}${keysSec(s)}${storageSec(m)}`;
}

// ───────────────────────── shared pieces ─────────────────────────

function compare(
  task: Task,
  title: Html | string,
  hint: string,
  rows: string[],
  cols: Column[],
  /** What the numbers in the table stand on. */
  foot: string,
  /** The models that are not columns. `other`: the one in use among them. */
  all: { count: number; list: () => Html; other?: string },
): Html {
  const open = S.allModels[task];
  const cls = (c: Column) => (c.on ? "on" : "");
  return html`
    <div class="cmp-head"><h2>${title}</h2><small>${hint}</small></div>
    <div class="group-card cmp-card">
      <table class="cmp">
        <thead><tr><td></td>${cols.map(
          (c) =>
            html`<th scope="col" class="${cls(c)}"><span class="cmp-badge${c.recommended ? " rec" : ""}">${c.badge}</span><span class="cmp-name">${c.name}</span><span class="cmp-blurb">${c.blurb}</span></th>`,
        )}</tr></thead>
        <tbody>${rows.map((r, i) => html`<tr><th scope="row">${r}</th>${cols.map((c) => html`<td class="${cls(c)}">${c.cells[i]}</td>`)}</tr>`)}</tbody>
        <tfoot><tr><td></td>${cols.map((c) => html`<td class="${cls(c)}"><div class="cmp-act">${c.action}</div></td>`)}</tr></tfoot>
      </table>
      <p class="cmp-foot">${foot}</p>
      ${
        all.count
          ? html`<button class="cmp-all${open ? " open" : ""}" data-action="toggleAllModels" data-task="${task}" aria-expanded="${open}"><span>${
              open ? tr("Show fewer models") : tr("Show {n} more models", { n: all.count })
            }</span>${all.other ? html`<span class="cmp-other">${tr("In use: {model}", { model: all.other })}</span>` : ""}${ICON.chev}</button>
      ${open ? html`<div class="cmp-list">${all.list()}</div>` : ""}`
          : ""
      }
    </div>`;
}

const inUse = () => html`<span class="in-use"><i></i>${tr("In use")}</span>`;
const yes = () => html`<span class="yes">${ICON.check}${tr("Supported")}</span>`;
const DASH = "—";

const usd = (n: number) => `$${n.toLocaleString(LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** "~$0.35 / hour". Unknown price: how it is paid, no number. */
const cost = (from: number | undefined, to = from) =>
  from === undefined || to === undefined
    ? tr("Pay per use")
    : tr("~{cost} / hour", { cost: from === to ? usd(from) : `${usd(from)}–${to.toLocaleString(LOCALE, { minimumFractionDigits: 2 })}` });

/** The day the prices were read, "Dec 16, 2026". */
const priceDay = (s: AiSettings) =>
  new Date(`${s.pricesAsOf}T00:00:00`).toLocaleDateString(LOCALE, { day: "numeric", month: "short", year: "numeric" });

const useButton = (choice: string) => html`<button class="btn" data-action="chooseAi" data-v="${choice}">${tr("Use")}</button>`;

const note = (text: string, kind = "") => html`<div class="note${kind ? ` ${kind}` : ""}">${ICON.info}<span>${text}</span></div>`;

/** "Use" on a cloud model; "Use…" when it will ask for a key first. */
const cloudAction = (s: AiSettings, k: KeyOwner, choice: string, on: boolean): Html =>
  on
    ? inUse()
    : html`<button class="btn" data-action="chooseAi" data-v="${choice}">${keyOf(s, k).source ? tr("Use") : tr("Use…")}</button>`;

/** Does this service have a key: "✓ …a1b2" or "No key yet". */
function keyState(s: AiSettings, k: KeyOwner): Html {
  const key = keyOf(s, k);
  return key.source
    ? html`<span class="yes ok">${ICON.check}<span class="keyhint">${key.hint ?? tr("Added")}</span></span>`
    : html`<span class="no-key">${tr("No key yet")}</span>`;
}

/** The chosen cloud model has no key (config.json, a key from the shell that is gone): add one, or go back to this computer. */
const keylessNote = (k: KeyOwner, local: string, localName: string) =>
  html`<div class="key-missing">${ICON.info}<span>${tr("{name} is chosen but has no API key, so it cannot run.", { name: ownerName(k) })}</span>
    <button class="btn" data-action="chooseAi" data-v="${local}">${tr("Use {model}", { model: localName })}</button>
    <button class="btn primary" data-action="openKey" data-k="${k}">${tr("Add API key")}</button></div>`;

/** Downloading or waiting in the download line (app/models.ts). */
const inLine = (i: ModelItem) => i.state === "downloading" || i.state === "queued";

/** Buttons and state of a model that runs on this computer. `on`: it is what runs now (not only the local choice). */
function localAction(i: ModelItem, on: boolean): Html {
  const btn = (action: string, label: string, primary = false) =>
    html`<button class="btn${primary ? " primary" : ""}" data-action="${action}" data-id="${i.id}" data-name="${i.name}" data-size="${gb(i.bytes)}">${label}</button>`;
  if (i.state === "downloading" && i.progress)
    return html`<span class="dl"><progress data-model="${i.id}" max="${i.progress.total}" value="${i.progress.done}" aria-label="${i.name}"></progress><span class="dl-pct" data-model-pct="${i.id}">${pct(i.progress)}%</span></span>${btn("cancelDownload", tr("Cancel"))}`;
  if (i.state === "queued" || i.state === "downloading")
    return html`<span class="value">${
      S.models?.paused
        ? tr("Paused while recording")
        : i.retryAt
          ? tr("Retrying at {time}", {
              time: new Date(i.retryAt).toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
            })
          : tr("Waiting…")
    }</span>${i.retryAt ? btn("downloadModel", tr("Try now")) : ""}${btn("cancelDownload", tr("Cancel"))}`;
  if (i.state === "missing")
    return btn("downloadModel", i.partial ? tr("Resume download") : tr("Download {size}", { size: gb(i.bytes) }), true);
  if (i.required) return html`<span class="value ok">${ICON.check}${tr("Installed")}</span>`;
  if (on) return inUse();
  const choice = `${i.kind === "whisper" ? "whisper" : "local"}:${i.id}`;
  // The local choice cannot be deleted even while a cloud model runs (main refuses): it is what "this computer" goes back to.
  return html`${useButton(choice)}${i.selected ? "" : btn("deleteModel", tr("Delete"))}`;
}

const errorLine = (i: ModelItem) => (i.error ? html`<small class="${i.retryAt ? "" : "bad"}">${i.error}</small>` : "");

function row(name: string, tags: (Html | string)[], lines: (Html | string)[], action: Html | string): Html {
  return html`<div class="grow-row model-row"><span class="label"><span class="model-name">${name}${tags}</span>${lines
    .filter(Boolean)
    .map((l) => (typeof l === "string" ? html`<small>${l}</small>` : l))}</span><span class="model-act">${action}</span></div>`;
}

const pill = (cls: string, text: string) => html`<span class="tag-pill ${cls}">${text}</span>`;

function localRow(i: ModelItem, on: boolean): Html {
  const meta = [
    tr("On-device"),
    gb(i.bytes),
    i.ramBytes ? tr("about {size} RAM while running", { size: gb(i.ramBytes) }) : "",
    i.license,
    i.state === "missing" && i.partial ? tr("{size} already downloaded", { size: gb(i.partial) }) : "",
  ];
  return row(
    i.name,
    [i.legacy ? pill("wait", tr("Old version")) : "", i.inUse ? pill("rec", tr("Running")) : ""],
    [i.blurb, meta.filter(Boolean).join(" · "), errorLine(i)],
    localAction(i, on),
  );
}

/** A local model set by hand in config.json (a path): shown while it is in use. */
const customRow = (name: string) => row(name, [], [tr("Your own model, set in config.json.")], inUse());

/** The chosen local model is not on this computer: on its way, or to download. Null when it is there. */
function missingNote(i: ModelItem | undefined): Html | null {
  if (!i || i.state === "installed") return null;
  return inLine(i)
    ? note(tr("{model} is downloading; it is used as soon as it is ready.", { model: i.name }))
    : note(tr("{model} is not downloaded yet: download it above.", { model: i.name }), "bad");
}

const selectedItem = (m: ModelsView, kind: "whisper" | "llm") => m.items.find((i) => i.kind === kind && i.selected);

const statusLine = (st: Status | null) => (st ? note(st.text, st.kind === "busy" ? "" : st.kind) : "");

// ───────────────────────── 1. speech recognition ─────────────────────────

function speechSec(s: AiSettings, m: ModelsView): Html {
  const a = s.asr;
  const local = a.engine === "whisper-local";
  const names: Record<MeetingLanguage, string> = { vi: tr("Vietnamese (with English terms)"), en: tr("English") };
  const title = html`${tr("Speech recognition for")} <select class="select" id="meetingLanguage" aria-label="${tr("Meeting language")}">${a.languages.map(
    (l) => html`<option value="${l}"${l === a.language ? " selected" : ""}>${names[l]}</option>`,
  )}</select>`;
  const hint =
    a.language === "vi"
      ? tr("Choose the language people speak, then a model. Applies from the next recording.")
      : tr(
          "Applies from the next recording. Meetings already recorded keep their language, and summaries are still written in Vietnamese.",
        );

  const cols = a.picks.flatMap((p): Column[] => {
    const base = { badge: p.badge, recommended: p.recommended, blurb: p.blurb };
    if (p.engine === "soniox") {
      const on = a.engine === "soniox";
      return [
        {
          ...base,
          name: sonioxName(a),
          on,
          cells: [
            tr("Cloud"),
            a.sonioxRealtime ? tr("Right away") : tr("After 40–60 s"),
            a.sonioxTerms ? yes() : DASH,
            DASH,
            cost(a.sonioxCost.from, a.sonioxCost.to),
            keyState(s, "soniox"),
          ],
          action: cloudAction(s, "soniox", "soniox", on),
        },
      ];
    }
    const i = m.items.find((x) => x.id === p.id);
    if (!i) return [];
    const on = local && i.selected;
    return [
      {
        ...base,
        name: i.name,
        on,
        cells: [tr("On-device"), tr("After 40–60 s"), yes(), gb(i.ramBytes), tr("Free"), tr("Not needed")],
        action: html`${localAction(i, on)}${errorLine(i)}`,
      },
    ];
  });

  const more = m.items.filter((i) => i.kind === "whisper" && !a.picks.some((p) => p.id === i.id));
  const custom = local && !selectedItem(m, "whisper");
  const other = a.engine === "openai-compatible";
  const list = () => html`${more.map((i) => localRow(i, local && i.selected))}${custom ? customRow(m.whisper.name) : ""}
      ${other ? row(S.st?.asr.name ?? "OpenAI-compatible", [], [tr("OpenAI-compatible endpoint, configured in config.json (asr.cloud).")], inUse()) : ""}`;

  const status =
    a.engine === "soniox"
      ? a.sonioxKey.source
        ? note(tr("Meeting audio is sent to Soniox for transcription and deleted there right after."))
        : keylessNote("soniox", `whisper:${m.whisper.ref}`, m.whisper.name)
      : local
        ? missingNote(selectedItem(m, "whisper"))
        : null;
  return html`${compare(
    "asr",
    title,
    hint,
    [
      tr("Processing location"),
      tr("Text while recording"),
      tr("Takes your terms"),
      tr("Memory in use"),
      tr("Cost estimate"),
      tr("API key"),
    ],
    cols,
    a.sonioxRealtime
      ? tr(
          "Estimate per hour of meeting, from list prices on {date}. Soniox costs more the more you speak: your voice is billed separately.",
          { date: priceDay(s) },
        )
      : tr("Estimate per hour of meeting, from list prices on {date}.", { date: priceDay(s) }),
    {
      count: more.length + (custom ? 1 : 0) + (other ? 1 : 0),
      list,
      other: cols.some((c) => c.on) ? undefined : local ? m.whisper.name : S.st?.asr.name,
    },
  )}
    ${status ?? ""}${statusLine(S.modelsStatus)}`;
}

/** One choice for both Soniox models (stt-rt-* while recording, stt-async-* after): only their version, "v6". */
function sonioxName(a: AiSettings["asr"]): string {
  const v = /\bv\d+\b/.exec(a.sonioxModel)?.[0];
  return v ? `Soniox ${v}` : "Soniox";
}

// ───────────────────────── 2. notes (proofreading + summary) ─────────────────────────

function notesSec(s: AiSettings, m: ModelsView): Html {
  const apiIds = Object.keys(s.apis) as ApiProviderId[];
  const isApi = (k: string): k is ApiProviderId => k in s.apis;
  const local = s.provider === "local";
  const models = m.items.filter((i) => i.kind === "llm");
  const chosen = selectedItem(m, "llm");
  const main = chosen ?? models.find((i) => i.recommended);

  const cols: Column[] = [];
  if (main)
    cols.push({
      name: main.name,
      badge: tr("On-device"),
      recommended: false,
      blurb: tr("Private: nothing leaves this computer. Slower, and weaker on long meetings with many topics."),
      on: local && main.selected,
      cells: [tr("On-device"), tr("Nothing"), gb(main.ramBytes), tr("Free"), tr("Not needed")],
      action: html`${localAction(main, local && main.selected)}${errorLine(main)}`,
    });
  // The project's own LLM: for Pro, otherwise the lock. Which models: the server says (main's cloud-llm.ts).
  const cl = s.cloud;
  const clState = S.st?.features?.llm ?? "locked";
  const clOn = s.provider === "cloud" && clState === "available" && !cl?.gone;
  const clName = (id: string) => cl?.models.find((x) => x.id === id)?.name ?? id;
  if (cl)
    cols.push({
      name: clName(cl.model),
      badge: `${S.st?.appName ?? ""} Pro`,
      recommended: false,
      blurb: tr("No API key and no separate bill. Fast, and good on long meetings with many topics."),
      on: clOn,
      cells: [tr("Cloud"), tr("Transcript and “My notes”"), DASH, tr("Included in Pro"), tr("Not needed")],
      action:
        clState === "available"
          ? cl.gone
            ? html`<small class="bad">${tr("No longer offered")}</small>`
            : clOn
              ? inUse()
              : useButton(`cloud:${cl.model}`)
          : lockButton("llm", clState === "expired" ? tr("Renew") : tr("Use")),
    });
  // The user's own Claude Code, before the Anthropic API: the same models, on their Claude plan, no key here. Not installed → how to get it instead of "Use".
  const cc = s.claudeCode;
  const ccInstall = () => html`<button class="btn" data-action="openClaudeCodeSetup">${tr("How to install…")}</button>`;
  const ccAction = (model: string, on: boolean): Html =>
    on
      ? inUse()
      : cc.command
        ? html`<button class="btn" data-action="chooseAi" data-v="cc:${model}">${tr("Use")}</button>`
        : html`<small class="no-key">${tr("Not installed")}</small>`;
  // Chosen but gone from this machine: it cannot run, so it is not "In use" (notesStatus says what happens to the next notes).
  const ccOn = s.provider === "claude-code" && !!cc.command;
  cols.push({
    name: cc.recommended,
    badge: `${tr("Recommended")} · Claude Code`,
    recommended: true,
    blurb: tr("Runs through Claude Code on this computer with your Claude plan, and counts toward its usage limits."),
    on: ccOn && cc.model === cc.recommended,
    cells: [tr("Cloud"), tr("Transcript and “My notes”"), DASH, tr("Included in your Claude plan"), tr("Not needed")],
    action: html`${ccAction(cc.recommended, ccOn && cc.model === cc.recommended)}${cc.command ? "" : ccInstall()}`,
  });
  for (const p of apiIds) {
    const api = s.apis[p];
    const on = s.provider === p;
    cols.push({
      name: api.model,
      badge: api.name,
      recommended: false,
      blurb: tr("Faster, and better on long meetings with many topics."),
      on,
      cells: [tr("Cloud"), tr("Transcript and “My notes”"), DASH, cost(api.costPerHour[api.model]), keyState(s, p)],
      action: cloudAction(s, p, `api:${p}:${api.model}`, on),
    });
  }

  // The column is always the recommended model; another one in use is in the list, named on its button (`other`).
  const ccOthers = cc.models.filter((x) => x !== cc.recommended);
  const ccGroup = () =>
    html`<div class="grow-row cmp-group"><span class="label">Claude Code</span>${
      cc.command
        ? html`<small class="path">${cc.command}</small>`
        : html`<small>${tr("Install Claude Code and sign in, then reopen this page.")}</small>${ccInstall()}`
    }</div>
      ${ccOthers.map((x) => row(x, [], [tr("Included in your Claude plan")], ccAction(x, ccOn && x === cc.model)))}`;

  const clOthers = clState === "available" ? (cl?.models.filter((x) => x.id !== cl.model) ?? []) : [];
  const clGroup = () =>
    clOthers.length
      ? html`<div class="grow-row cmp-group"><span class="label">${featureText("llm").name}</span></div>
      ${clOthers.map((x) => row(x.name, [], [tr("Included in Pro")], useButton(`cloud:${x.id}`)))}`
      : "";

  /** The provider's models other than the one in the comparison. */
  const others = (p: ApiProviderId) => s.apis[p].models.filter((x) => x !== s.apis[p].model);
  const apiGroup = (p: ApiProviderId) => {
    const api = s.apis[p];
    const key = !!api.key.source;
    return html`<div class="grow-row cmp-group"><span class="label">${api.name} API</span>${keyState(s, p)}</div>
      ${others(p).map((x) => row(x, [], [x in api.costPerHour ? cost(api.costPerHour[x]) : ""], cloudAction(s, p, `api:${p}:${x}`, false)))}
      ${
        !key
          ? ""
          : S.customModel === p
            ? html`<div class="grow-row"><input id="customModel" class="input key-input" type="text" aria-label="${tr("Model name")}" placeholder="${tr("Model name exactly as {name} writes it", { name: api.name })}" autocomplete="off" spellcheck="false">
            <button class="btn primary" data-action="saveModel" data-p="${p}">${tr("Save")}</button></div>`
            : html`<div class="grow-row"><button class="link" data-action="customModel" data-p="${p}">${tr("Enter another name…")}</button></div>`
      }`;
  };
  const custom = local && !chosen;
  const list = () =>
    html`${models.filter((i) => i !== main).map((i) => localRow(i, local && i.selected))}${custom ? customRow(m.llm.name) : ""}${clGroup()}${ccGroup()}${apiIds.map(apiGroup)}`;
  const count =
    models.filter((i) => i !== main).length +
    (custom ? 1 : 0) +
    apiIds.reduce((n, p) => n + others(p).length, 0) +
    ccOthers.length +
    clOthers.length;

  const needsKey = isApi(s.provider) && !s.apis[s.provider].key.source ? s.provider : null;
  return html`${compare(
    "llm",
    tr("Proofreading and summary"),
    tr("Fixes misheard terms, then writes the summary and the action items."),
    [tr("Processing location"), tr("Data sent out"), tr("Memory in use"), tr("Cost estimate"), tr("API key")],
    cols,
    tr(
      "Estimate per hour of meeting, from list prices on {date}. The real bill depends on how much is said and how long the model thinks.",
      { date: priceDay(s) },
    ),
    { count, list, other: custom ? m.llm.name : ccOn && cc.model !== cc.recommended ? cc.model : undefined },
  )}
    ${needsKey ? keylessNote(needsKey, `local:${m.llm.ref}`, m.llm.name) : notesStatus(s, m)}
    ${statusLine(S.modelStatus)}`;
}

/** What the next notes are made with, or why they will have no summary. */
function notesStatus(s: AiSettings, m: ModelsView): Html {
  const eff = s.effective;
  const chosen = s.provider === "local" ? selectedItem(m, "llm") : undefined;
  if (s.provider === "cloud" && s.cloud?.gone)
    return note(
      tr("{model} is no longer offered, so the next notes will have no summary: choose another model.", { model: s.cloud.model }),
      "bad",
    );
  if (eff.kind === "none") {
    if (chosen && inLine(chosen))
      return note(tr("The next notes wait until {model} is downloaded, then are summarized on this computer.", { model: chosen.name }));
    return missingNote(chosen) ?? note(tr("The next notes will have no summary: {reason}.", { reason: eff.label }), "bad");
  }
  return note(tr("For meetings that already have notes, click “Summarize again” to use another model; the earlier version is kept."));
}

// ───────────────────────── 3. API keys ─────────────────────────

function keysSec(s: AiSettings): Html {
  const owners: KeyOwner[] = ["soniox", ...(Object.keys(s.apis) as ApiProviderId[])];
  const keyRow = (k: KeyOwner) => {
    const key = keyOf(s, k);
    const st = S.keyStatus[k];
    const btn = (action: string, label: string, off = false) =>
      html`<button class="btn" data-action="${action}" data-k="${k}"${off ? " disabled" : ""}>${label}</button>`;
    const lines = [
      k === "soniox" ? tr("For speech recognition") : tr("For proofreading and summary"),
      key.source === "env" ? tr("From an environment variable") : "",
      st ? html`<small class="${st.kind === "busy" ? "" : st.kind}">${st.text}</small>` : "",
    ];
    return row(
      ownerName(k),
      [keyState(s, k)],
      lines,
      key.source
        ? html`${btn("testKey", tr("Check"), st?.kind === "busy")}${btn("openKey", tr("Replace…"))}${key.source === "app" ? btn("removeKey", tr("Remove key")) : ""}`
        : btn("openKey", tr("Add API key…")),
    );
  };
  return html`
    <div class="cmp-head"><h2>${tr("API keys")}</h2><small>${tr("Only cloud models need one. Keys are stored encrypted by the operating system.")}</small></div>
    <div class="group-card">${owners.map(keyRow)}</div>`;
}

// ───────────────────────── 4. components, disk space ─────────────────────────

function storageSec(m: ModelsView): Html {
  return html`
    <div class="cmp-head"><h2>${tr("Components and storage")}</h2><small>${tr(
      "Models are downloaded from their publishers and checked before use. A stopped download resumes where it left off.",
    )}</small></div>
    <div class="group-card">
      ${m.items.filter((i) => i.required).map((i) => row(i.name, [], [i.blurb, `${gb(i.bytes)} · ${i.license}`, errorLine(i)], localAction(i, false)))}
      <div class="grow-row"><span class="label"><span data-models-disk>${diskText(m)}</span><small class="path">${m.dir}</small></span>
      <button class="btn" data-action="revealModels">${tr("Open folder")}</button></div>
    </div>`;
}

function diskText(m: ModelsView): string {
  return m.freeBytes === null
    ? tr("{used} used by models", { used: gb(m.usedBytes) })
    : tr("{used} used by models · {free} free on this disk", { used: gb(m.usedBytes), free: gb(m.freeBytes) });
}

// ───────────────────────── updates ─────────────────────────

/** Download progress without rebuilding the pane (main pushes it a few times a second). */
export function patchModelProgress(): void {
  const disk = document.querySelector("[data-models-disk]");
  if (disk && S.models) disk.textContent = diskText(S.models);
  for (const i of S.models?.items ?? []) {
    if (!i.progress) continue;
    const bar = document.querySelector<HTMLProgressElement>(`progress[data-model="${CSS.escape(i.id)}"]`);
    if (bar) bar.value = i.progress.done;
    const label = document.querySelector(`[data-model-pct="${CSS.escape(i.id)}"]`);
    if (label) label.textContent = `${pct(i.progress)}%`;
  }
}

/** What the pane shows of the models, progress aside (that is patched, not re-rendered). */
export function modelsKey(): string {
  const m = S.models;
  if (!m) return "";
  return `${m.whisper.ref}|${m.llm.ref}|${m.items.map((i) => `${i.id}/${i.state}/${i.selected}/${i.inUse}/${i.partial > 0}/${i.error ?? ""}/${i.retryAt ?? ""}`).join()}|${m.paused ?? ""}|${JSON.stringify(S.modelsStatus)}|${JSON.stringify(S.allModels)}`;
}
