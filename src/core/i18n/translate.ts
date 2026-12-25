/**
 * UI language: several languages, English by default, English keys; only the UI, not the ASR/summary language.
 *
 * Gettext-style: the English text in the code IS the key (`t("New recording")`); a missing translation
 * falls back to it. Each language is a JSON dictionary key → text: src/core/i18n/vi.json (every key) and
 * src/core/i18n/en.json (only plurals: key = the "other" form). `{name}` placeholders are filled from `vars`;
 * an entry may be `{ one, other }`, picked by `vars.n`. test/core/i18n.test.ts checks every `t("…")` in the
 * UI code has a Vietnamese entry with the same placeholders. Text that is about macOS (⌘, menu bar, System Settings)
 * has its Windows wording in <lang>.windows.json (index.ts); the test finds a text that needs one and has none.
 *
 * Pure: shared by main (src/core/i18n/index.ts) and copied into the renderer scripts (no imports there).
 */
export type Entry = string | { one: string; other: string };
export type Dict = Record<string, Entry>;
export type Vars = Record<string, string | number>;

const UI_LANGS = ["vi", "en"] as const;
export type UiLang = (typeof UI_LANGS)[number];
/** Cài đặt → Ngôn ngữ giao diện: a language, or follow the system. */
export type LangPref = UiLang | "system";

export function isLangPref(v: unknown): v is LangPref {
  return v === "system" || (UI_LANGS as readonly unknown[]).includes(v);
}

/** "system": Vietnamese when the system's first preferred language is Vietnamese, otherwise English (the default). */
export function resolveLang(pref: LangPref, systemLangs: readonly string[]): UiLang {
  if (pref !== "system") return pref;
  return /^vi\b/i.test(systemLangs[0] ?? "") ? "vi" : "en";
}

export function translate(dict: Dict | null, key: string, vars?: Vars): string {
  const e = dict?.[key];
  let s = e === undefined ? key : typeof e === "string" ? e : Number(vars?.n) === 1 ? e.one : e.other;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
  return s;
}
