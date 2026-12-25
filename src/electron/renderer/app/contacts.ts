/**
 * Danh bạ (sidebar, under Home): the saved voices as contacts, one line each. Name and title read as text and are
 * edited in place (saved on Enter / leaving the field); a new name also replaces the old one in the notes that name
 * this voice (app/meeting-service.ts editContact). The avatar plays a sample of the voice from its newest meeting.
 */
import { $, B, S } from "./state.js";
import { html, type Html } from "./html.js";
import { ICON, LOCALE, initials, minutes, toast, tone, tr } from "./ui.js";
import { fold } from "./search.js";
import { toggleSample } from "./meeting.js";
import { renderMain, renderSidebar } from "./shell.js";

export async function loadContacts(): Promise<void> {
  S.contacts = await B.listContacts();
  S.voices = await B.listVoices();
}

export function contactsKey(): string {
  return `${S.st?.sync?.state}:${S.contactsQuery}:${JSON.stringify(S.contacts)}`;
}

/** S.playing key of a contact's sample. */
export const contactKey = (id: string) => `contact/${id}`;

function contactRow(c: ContactItem): Html {
  const locked = !!S.st?.recording;
  const voice = tr("{time} of voice samples · updated {date}", {
    time: minutes(c.sec),
    date: new Date(c.updatedAt).toLocaleDateString(LOCALE),
  });
  return html`<div class="ct">
    <button class="avatar tone${tone(c.id)}${S.playing?.key === contactKey(c.id) ? " on" : ""}" data-action="playContact" data-voice="${c.id}" aria-label="${tr("Play a sample of {name}", { name: c.name })}" title="${
      locked ? tr("No playback while recording") : `${tr("Play sample")} · ${voice}`
    }"${locked ? " disabled" : ""}><span>${initials(c.name)}</span>${ICON.play}${ICON.stop}</button>
    <input class="input ct-name" data-contact="${c.id}" data-field="name" value="${c.name}" maxlength="60" spellcheck="false" autocomplete="off" aria-label="${tr("Contact name")}">
    <input class="input ct-title" data-contact="${c.id}" data-field="title" value="${c.title}" maxlength="80" spellcheck="false" autocomplete="off" placeholder="${tr("Add a title")}" aria-label="${tr("Title")}">
    <button class="btn icon ct-del" data-action="deleteVoice" data-voice="${c.id}" data-name="${c.name}" title="${tr("Delete")}" aria-label="${tr("Delete “{name}”", { name: c.name })}">${ICON.trash}</button>
  </div>`;
}

export function viewContacts(): Html {
  const all = S.contacts;
  const head = html`<h1 class="h1">${tr("Contacts")}</h1>`;
  if (!all) return html`<div class="page contacts">${head}</div>`;
  if (!all.length)
    return html`<div class="page contacts">${head}<div class="list-empty"><h2>${tr("No contacts yet")}</h2>
      <p>${tr("Open a meeting, go to the “Speakers” tab and name a voice: that person shows up here.")}</p></div></div>`;
  const q = fold(S.contactsQuery.trim());
  const list = q ? all.filter((c) => fold(`${c.name} ${c.title}`).includes(q)) : all;
  return html`<div class="page contacts">${head}
    <p class="ct-lead">${tr("Your next meetings recognize these people’s voices and name them. Click a picture to hear the voice, a name or title to edit it.")}</p>
    ${all.length > 5 ? html`<input id="contactSearch" class="input ct-search" type="search" placeholder="${tr("Search contacts")}" value="${S.contactsQuery}" spellcheck="false">` : ""}
    ${
      list.length
        ? html`<div class="group-card"><div class="ct ct-cols" aria-hidden="true"><span></span><span>${tr("Contact name")}</span><span>${tr("Title")}</span><span></span></div>${list.map(contactRow)}</div>`
        : html`<div class="list-empty">${tr("No matching contacts.")}</div>`
    }
    <div class="note">${ICON.info}<span>${
      S.st?.sync?.state === "on"
        ? tr(
            "Only voice features (numbers) are stored, never audio: on this computer and, encrypted, on the others you sync. Let the people whose voices you save know.",
          )
        : tr("Only voice features (numbers) are stored, never audio, and only on this computer. Let the people whose voices you save know.")
    }</span></div></div>`;
}

/** Play a contact's voice (again = stop) and say which meeting it is from: a wrong match is then easy to trace. */
export async function playContact(id: string): Promise<void> {
  const name = S.contacts?.find((c) => c.id === id)?.name ?? "";
  const load = async () => {
    const clip = await B.contactClip(id);
    if (S.st?.recording) return null;
    if (clip) toast(tr("From “{title}”, {date}", { title: clip.title, date: new Date(clip.createdAt).toLocaleDateString(LOCALE) }), 4000);
    else toast(tr("No voice sample of {name} left: their meetings were deleted or kept none.", { name }), 4000);
    return clip?.bytes ?? null;
  };
  // Only the avatars change: a re-render would drop what is being typed in a name or title.
  await toggleSample(contactKey(id), load, () => {
    for (const b of document.querySelectorAll<HTMLElement>('[data-action="playContact"]'))
      b.classList.toggle("on", S.playing?.key === contactKey(b.dataset.voice!));
  });
}

/** A name or title field left (or Enter): save it when it changed. */
export async function saveContactField(input: HTMLInputElement): Promise<void> {
  const id = input.dataset.contact!;
  const field = input.dataset.field as "name" | "title";
  const c = S.contacts?.find((x) => x.id === id);
  if (!c) return;
  const v = input.value.replace(/\s+/g, " ").trim();
  // Not touched: what is known by now may be newer than what the field shows (synced from another computer).
  if (input.value === input.defaultValue || v === c[field]) {
    input.value = c[field];
    return;
  }
  if (field === "name" && !v) {
    input.value = c.name;
    return;
  }
  const r = await B.editContact(id, { [field]: v });
  if (!r.ok) {
    toast(r.error ?? tr("Could not save."), 4000);
    input.value = c[field];
    return;
  }
  if (field === "name")
    toast(
      r.renamed ? tr("Renamed. {n} meeting notes now use “{name}”.", { n: r.renamed, name: v }) : tr("Renamed to “{name}”.", { name: v }),
    );
  await loadContacts();
  // Re-rendering drops the field the user tabbed to: focus it again.
  const a = document.activeElement as HTMLElement | null;
  const next = a?.dataset.contact ? `input[data-contact="${CSS.escape(a.dataset.contact)}"][data-field="${a.dataset.field}"]` : null;
  renderSidebar();
  renderMain(true);
  if (next) $<HTMLInputElement>(next)?.focus();
}

/** Escape in a field: back to the saved value. */
export function resetContactField(input: HTMLInputElement): void {
  const c = S.contacts?.find((x) => x.id === input.dataset.contact);
  if (c) input.value = c[input.dataset.field as "name" | "title"];
  input.blur();
}

export function filterContacts(q: string): void {
  S.contactsQuery = q;
  renderMain();
  const el = $<HTMLInputElement>("#contactSearch");
  if (el && document.activeElement !== el) {
    el.focus();
    el.setSelectionRange(q.length, q.length);
  }
}
