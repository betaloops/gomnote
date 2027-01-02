/**
 * The optional account on the project's server (docs/design/pro.md): sign in with Google or Microsoft through the browser, stay
 * signed in, sign out, keep the profile (Settings → Profile) the same as the account's, and know which Pro features the
 * account may use. The refresh token stays here and in secrets.json (encrypted): never in the log, the renderer or the
 * CLI. Only Pro features depend on being signed in.
 */
import { createHash, randomBytes } from "node:crypto";
import type { CloudClient, CloudSession, CloudUser, Entitlements, FeatureId, FeatureState, Profile } from "../core/cloud.js";
import { HttpError } from "../core/errors.js";
import { lang, t } from "../core/i18n/index.js";
import { featureStates, proUntil } from "../domain/account/features.js";
import type { Loopback } from "../adapters/cloud/loopback.js";
import type { AccountView } from "../electron/ipc/views.js";

export const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
/** Signed in: how often the profile is compared with the account (changed on another computer, unsent edits). */
export const SYNC_EVERY_MS = 3600_000;
/** After "Upgrade" was clicked: how long coming back to the app asks the server again. */
export const UPGRADE_WAIT_MS = 3600_000;

/** Where the session is kept: one encrypted string (KeyStore), or memory in dev runs. */
export interface SecretSlot {
  get(): string | null;
  set(v: string | null): void;
}

export class MemorySlot implements SecretSlot {
  private v: string | null = null;
  get = () => this.v;
  set = (v: string | null) => {
    this.v = v;
  };
}

/**
 * `origin`: a session belongs to one server; its token is never sent to another (a development server).
 * `pending`: profile fields edited here that the server does not have yet. `entitlements`: the server's last answer, so
 * someone who paid sees no lock while offline.
 */
type Saved = Pick<CloudSession, "refreshToken" | "user"> & {
  origin: string;
  entitlements?: Entitlements;
  pending?: Partial<Profile>;
};

export interface AccountDeps {
  client: CloudClient;
  origin: string;
  slot: SecretSlot;
  /** This computer's copy of the profile (profile.ts). `set` throws when the value is not acceptable. */
  profile: { readonly value: Profile; set(p: Partial<Profile>): unknown };
  listen: (state: string, page: (ok: boolean) => string) => Promise<Loopback>;
  openBrowser: (url: string) => Promise<void>;
  /** The account to show changed. `finished`: a sign-in in the browser just ended, bring the app forward. */
  onChange: (v: AccountView, finished: boolean) => void;
  log: (m: string) => void;
  timeoutMs?: number;
}

const token = () => randomBytes(32).toString("base64url");

export class AccountService {
  private user: CloudUser | null = null;
  private entitlements: Entitlements | null = null;
  private upgradeUntil = 0;
  /** Good for an hour; only in memory. */
  private access: string | null = null;
  private error: string | null = null;
  /** What the window still has to say about the sign-in that just ended. */
  private greet: { trialDays: number | null } | null = null;
  /** The server refused the last session. */
  private ended = false;
  /** Ends the sign-in waiting for the browser. */
  private cancel: (() => void) | null = null;
  /** Changes with every sign-in and sign-out: an answer to an older request is dropped. */
  private turn = 0;
  /** The last try to sync the profile failed with edits still to send. */
  private unsynced = false;
  private syncing: Promise<void> = Promise.resolve();
  /** The last sync asked for, until it is done. */
  private running: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly d: AccountDeps) {}

  get view(): AccountView {
    if (this.cancel) return { state: "signing-in", error: null };
    return this.user
      ? {
          state: "signed-in",
          email: this.user.email,
          unsynced: this.unsynced,
          error: this.error,
          proUntil: proUntil(this.entitlements, Date.now()),
          greet: this.greet,
        }
      : { state: "signed-out", error: this.error };
  }

  /** Signed out by the server, not by the user. */
  get lapsed(): boolean {
    return !this.user && this.ended;
  }

  /** null = signed out. */
  get userId(): string | null {
    return this.user?.id ?? null;
  }

  /**
   * A request that needs the account. The access token is used until the server refuses it, then the session is refreshed.
   * Each refresh ends the token before it, so requests at the same time share one, and a request whose token was replaced
   * under way goes again with the new one. 403: the features are asked for again, so the lock shows. Throws HttpError, or
   * the network's error.
   */
  async call<T>(run: (accessToken: string) => Promise<T>): Promise<T> {
    for (let tries = 0; ; tries++) {
      if (!this.user) throw new HttpError(401, "signed out");
      const used = this.access;
      try {
        if (used) return await run(used);
      } catch (e) {
        if (e instanceof HttpError && e.status === 403) void this.sync();
        if (!(e instanceof HttpError) || e.status !== 401 || tries >= 2) throw e;
      }
      // Replaced by someone else meanwhile: that one is good.
      if (this.access && this.access !== used) continue;
      this.access = null;
      await (this.running ?? this.sync());
      if (this.user && !this.access) throw new Error("the session could not be refreshed");
    }
  }

  /** Pro features as the account may use them now, from the server's last answer. */
  get features(): Record<FeatureId, FeatureState> {
    return featureStates(this.entitlements, Date.now());
  }

  /** The user went to the website to upgrade: the answer may be different when they come back. */
  upgradeOpened(): void {
    this.upgradeUntil = Date.now() + UPGRADE_WAIT_MS;
  }

  /** The app's window has the focus again. */
  focused(): void {
    if (this.user && Date.now() < this.upgradeUntil) void this.sync();
  }

  /** At launch: signed in at once from the saved session (works offline), then checked with the server. */
  async restore(): Promise<void> {
    const saved = this.saved();
    if (!saved) return;
    this.user = saved.user;
    this.entitlements = saved.entitlements ?? null;
    const synced = this.sync(); // first, so that what `changed` sets off waits for this refresh
    this.changed();
    await synced;
  }

  /** restore(), then a sync every hour while the app runs. */
  start(): void {
    void this.restore();
    this.timer ??= setInterval(() => void this.sync(), SYNC_EVERY_MS);
    this.timer.unref?.();
  }

  /** The user changed these profile fields here: send them now, or at a later sync when the server cannot be reached. */
  profileEdited(p: Partial<Profile>): void {
    const saved = this.saved();
    if (!saved || !this.user) return;
    this.write({ ...saved, pending: { ...saved.pending, ...p } });
    void this.sync();
  }

  /**
   * Sends unsent edits, then takes the account's profile. Never throws. One at a time: each refresh replaces the
   * refresh token, so two at once could leave the older one saved.
   */
  sync(): Promise<void> {
    const run = this.syncing
      .then(() => this.syncNow())
      .finally(() => {
        if (this.running === run) this.running = null;
      });
    this.running = run;
    this.syncing = run;
    return run;
  }

  private async syncNow(): Promise<void> {
    const saved = this.saved();
    if (!saved || !this.user) return;
    const turn = this.turn;
    try {
      const s = await this.d.client.refresh(saved.refreshToken);
      if (turn !== this.turn) return;
      this.save(s, this.pending());
      const sent = this.pending();
      if (Object.keys(sent).length) {
        const user = await this.d.client.updateProfile(s.accessToken, sent);
        if (turn !== this.turn) return;
        // Edited again meanwhile: that value is still to send.
        const left = Object.entries(this.pending()).filter(([k, v]) => sent[k as keyof Profile] !== v);
        this.save({ ...s, user }, Object.fromEntries(left));
      }
      this.takeProfile();
      this.unsynced = false;
      this.changed();
    } catch (e) {
      if (turn !== this.turn) return;
      this.d.log(`account: sync failed: ${(e as Error).message}`);
      if (e instanceof HttpError && e.status === 401) {
        this.forget();
        this.ended = true;
        this.error = t("Your session has ended. Sign in again.");
      } else {
        // Offline, server down: still signed in.
        this.unsynced = Object.keys(this.pending()).length > 0;
      }
      this.changed();
    }
  }

  /** The account's profile becomes this computer's, except for edits not sent yet. */
  private takeProfile(): void {
    if (!this.user) return;
    const { name, about } = this.user;
    try {
      this.d.profile.set({ name, about, ...this.pending() });
    } catch (e) {
      this.d.log(`account: profile not taken: ${(e as Error).message}`);
    }
  }

  /** Opens the browser and waits for it; called again meanwhile, starts over. Never throws: the outcome is in `view`. */
  async signIn(): Promise<void> {
    if (this.user) return;
    this.cancel?.();
    const turn = ++this.turn;
    this.error = null;
    const abort = new Promise<null>((r) => {
      this.cancel = () => r(null);
    });
    this.changed();
    let loop: Loopback | null = null;
    let timer: NodeJS.Timeout | undefined;
    let error: string | null = null;
    let answered = false;
    try {
      const verifier = token();
      const state = token();
      loop = await this.d.listen(state, (ok) =>
        ok ? t("You can close this tab and go back to the app.") : t("Not signed in. Go back to the app to try again."),
      );
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      await this.d.openBrowser(this.d.client.signInUrl({ redirectUri: loop.redirectUri, challenge, state, lang: lang() }));
      const timeout = new Promise<{ error: string }>((r) => {
        timer = setTimeout(() => r({ error: "timeout" }), this.d.timeoutMs ?? SIGN_IN_TIMEOUT_MS);
      });
      const r = await Promise.race([loop.result, timeout, abort]);
      if (turn !== this.turn || !r) return;
      if ("error" in r) {
        answered = r.error !== "timeout";
        if (r.error !== "access_denied")
          error = r.error === "timeout" ? t("The sign-in took too long. Try again.") : t("Could not sign in. Try again.");
        this.d.log(`account: sign-in: ${r.error}`);
      } else {
        answered = true;
        const s = await this.d.client.exchangeCode(r.code, verifier);
        if (turn !== this.turn) {
          await this.d.client.signOut(s.refreshToken).catch(() => {});
          return;
        }
        // The account's profile wins; what it does not have yet comes from this computer.
        const own = Object.entries(this.d.profile.value).filter(([k, v]) => v && !s.user[k as keyof Profile]);
        this.save(s, Object.fromEntries(own));
        this.greet = { trialDays: s.trialStarted?.days ?? null };
        this.takeProfile();
        if (own.length) void this.sync();
        this.d.log("account: signed in");
      }
    } catch (e) {
      this.d.log(`account: sign-in failed: ${(e as Error).message}`);
      error = t("Could not sign in. Try again.");
    } finally {
      clearTimeout(timer);
      loop?.close();
      if (turn === this.turn) {
        this.cancel = null;
        this.error = error;
        this.changed(answered);
      }
    }
  }

  /** The window told the user. */
  greeted(): void {
    if (!this.greet) return;
    this.greet = null;
    this.changed();
  }

  cancelSignIn(): void {
    if (!this.cancel) return;
    this.turn++;
    this.cancel();
    this.cancel = null;
    this.changed();
  }

  /** Signed out here whatever happens; the server is told when it can be reached. */
  async signOut(): Promise<void> {
    const saved = this.saved();
    this.turn++;
    this.forget();
    this.error = null;
    this.changed();
    if (!saved) return;
    try {
      await this.d.client.signOut(saved.refreshToken);
    } catch (e) {
      this.d.log(`account: the server was not told of the sign-out: ${(e as Error).message}`);
    }
  }

  private saved(): Saved | null {
    try {
      const s = JSON.parse(this.d.slot.get() ?? "null") as Saved | null;
      return s?.origin === this.d.origin && s.refreshToken && s.user ? s : null;
    } catch {
      return null;
    }
  }

  private pending(): Partial<Profile> {
    return this.saved()?.pending ?? {};
  }

  private save(s: CloudSession, pending: Partial<Profile>): void {
    this.user = s.user;
    this.entitlements = s.entitlements;
    this.access = s.accessToken;
    this.write({ origin: this.d.origin, refreshToken: s.refreshToken, user: s.user, entitlements: s.entitlements, pending });
  }

  private write({ pending, ...s }: Saved): void {
    const saved: Saved = pending && Object.keys(pending).length ? { ...s, pending } : s;
    this.d.slot.set(JSON.stringify(saved));
  }

  private forget(): void {
    this.user = null;
    this.greet = null;
    this.ended = false;
    this.entitlements = null;
    this.access = null;
    this.unsynced = false;
    this.d.slot.set(null);
  }

  private changed(finished = false): void {
    this.d.onChange(this.view, finished);
  }
}
