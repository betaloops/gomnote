/**
 * Current UI language for main-process code (menus, dialogs, errors shown in the app). English until
 * `setLang` is called (CLI, tests). See translate.ts.
 */
import en from "./en.json" with { type: "json" };
import enWindows from "./en.windows.json" with { type: "json" };
import vi from "./vi.json" with { type: "json" };
import viWindows from "./vi.windows.json" with { type: "json" };
import { translate, type Dict, type UiLang, type Vars } from "./translate.js";

export * from "./translate.js";

/**
 * en.json holds only the plural forms: the keys are English already. Text that names a key, a place or a setting of
 * macOS (⌘N, menu bar, System Settings…) has its Windows wording in <lang>.windows.json, laid over the dictionary there.
 */
export function dictsFor(platform: NodeJS.Platform): Record<UiLang, Dict> {
  const win = platform === "win32";
  return { en: { ...(en as Dict), ...(win ? enWindows : {}) }, vi: { ...(vi as Dict), ...(win ? viWindows : {}) } };
}

const DICTS = dictsFor(process.platform);
let current: UiLang = "en";

export function setLang(l: UiLang): void {
  current = l;
}

export function lang(): UiLang {
  return current;
}

export function dictOf(l: UiLang): Dict {
  return DICTS[l];
}

export function t(key: string, vars?: Vars): string {
  return translate(DICTS[current], key, vars);
}
