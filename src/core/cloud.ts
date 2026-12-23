/** The project's own server (docs/design/pro.md): optional, and never contacted while signed out. */
/** Settings → Profile. "" = not set. */
export interface Profile {
  name: string;
  about: string;
}

/** The profile is the account's: its name is Google's at the first sign-in, then whatever the user makes it. */
export interface CloudUser extends Profile {
  id: string;
  email: string;
}

/** What a sign-in or a refresh answers. The refresh token replaces the one before it; the access token lasts an hour. */
export interface CloudSession {
  accessToken: string;
  refreshToken: string;
  user: CloudUser;
}

export interface CloudClient {
  /** Page to open in the browser; it ends at `redirectUri` with `state` and a one-time code, or an error. */
  signInUrl(o: { redirectUri: string; challenge: string; state: string }): string;
  exchangeCode(code: string, verifier: string): Promise<CloudSession>;
  refresh(refreshToken: string): Promise<CloudSession>;
  signOut(refreshToken: string): Promise<void>;
  /** Changes only the fields given. */
  updateProfile(accessToken: string, p: Partial<Profile>): Promise<CloudUser>;
}
