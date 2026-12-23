/** The project's own server (docs/design/pro.md): optional, and never contacted while signed out. */
export interface CloudUser {
  id: string;
  email: string;
  /** "" = Google gave none. */
  name: string;
}

/** What a sign-in or a refresh answers. The refresh token replaces the one before it. */
export interface CloudSession {
  refreshToken: string;
  user: CloudUser;
}

export interface CloudClient {
  /** Page to open in the browser; it ends at `redirectUri` with `state` and a one-time code, or an error. */
  signInUrl(o: { redirectUri: string; challenge: string; state: string }): string;
  exchangeCode(code: string, verifier: string): Promise<CloudSession>;
  refresh(refreshToken: string): Promise<CloudSession>;
  signOut(refreshToken: string): Promise<void>;
}
