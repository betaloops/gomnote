/**
 * The user's profile (Cài đặt → Hồ sơ): their name and what they wrote about their work. Kept in config.json, which
 * the CLI reads too. Signed in, it is the account's profile (account.ts); this copy is what the app uses.
 */
import type { Profile } from "../core/cloud.js";
import type { Config } from "../core/config.js";
import { normalizeProfileAbout, normalizeProfileName, writeProfileAbout, writeProfileName } from "./settings.js";
import type { Store } from "./store.js";

export class ProfileService {
  constructor(private readonly d: { cfg: Pick<Config, "profile">; configFile: string; store: Store }) {}

  get value(): Profile {
    return { ...this.d.cfg.profile };
  }

  /** Saves the fields given and returns them as saved. Throws, with nothing saved, when one is too long. */
  set(p: Partial<Profile>): Partial<Profile> {
    const { cfg, configFile, store } = this.d;
    const next: Partial<Profile> = {};
    if (p.name !== undefined) next.name = normalizeProfileName(p.name);
    if (p.about !== undefined) next.about = normalizeProfileAbout(p.about);
    if (next.name !== undefined && next.name !== cfg.profile.name) {
      writeProfileName(configFile, next.name);
      cfg.profile.name = store.state.profileName = next.name;
    }
    if (next.about !== undefined && next.about !== cfg.profile.about) {
      writeProfileAbout(configFile, next.about);
      cfg.profile.about = store.state.profileAbout = next.about;
    }
    store.changed();
    return next;
  }
}
