/**
 * The optional account on the project's server (docs/design/pro.md): sign in with Google through the browser, stay
 * signed in, sign out. The refresh token stays here and in secrets.json (encrypted): never in the log, the renderer or
 * the CLI. Nothing else in the app depends on being signed in.
 */
import { createHash, randomBytes } from "node:crypto";
import type { CloudClient, CloudSession, CloudUser } from "../core/cloud.js";
import { HttpError } from "../core/errors.js";
import { t } from "../core/i18n/index.js";
import type { Loopback } from "../adapters/cloud/loopback.js";
import type { AccountView } from "../electron/ipc/views.js";

export const SIGN_IN_TIMEOUT_MS = 5 * 60_000;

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

/** `origin`: a session belongs to one server; its token is never sent to another (a development server). */
type Saved = CloudSession & { origin: string };

export interface AccountDeps {
  client: CloudClient;
  origin: string;
  slot: SecretSlot;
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
  private error: string | null = null;
  /** Ends the sign-in waiting for the browser. */
  private cancel: (() => void) | null = null;
  /** Changes with every sign-in and sign-out: an answer to an older request is dropped. */
  private turn = 0;

  constructor(private readonly d: AccountDeps) {}

  get view(): AccountView {
    if (this.cancel) return { state: "signing-in", error: null };
    return this.user
      ? { state: "signed-in", email: this.user.email, name: this.user.name, error: this.error }
      : { state: "signed-out", error: this.error };
  }

  /** At launch: signed in at once from the saved session (works offline), then checked with the server. */
  async restore(): Promise<void> {
    const saved = this.saved();
    if (!saved) return;
    this.user = saved.user;
    this.changed();
    const turn = this.turn;
    try {
      const s = await this.d.client.refresh(saved.refreshToken);
      if (turn !== this.turn) return;
      this.save(s);
      this.changed();
    } catch (e) {
      if (turn !== this.turn) return;
      this.d.log(`account: refresh failed: ${(e as Error).message}`);
      if (!(e instanceof HttpError && e.status === 401)) return; // offline, server down: still signed in
      this.forget();
      this.error = t("Your session has ended. Sign in again.");
      this.changed();
    }
  }

  /** Opens the browser and waits for it. Never throws: the outcome is in `view`. */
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
      await this.d.openBrowser(this.d.client.signInUrl({ redirectUri: loop.redirectUri, challenge, state }));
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
        this.save(s);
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

  private save(s: CloudSession): void {
    const saved: Saved = { origin: this.d.origin, refreshToken: s.refreshToken, user: s.user };
    this.d.slot.set(JSON.stringify(saved));
    this.user = s.user;
  }

  private forget(): void {
    this.user = null;
    this.d.slot.set(null);
  }

  private changed(finished = false): void {
    this.d.onChange(this.view, finished);
  }
}
