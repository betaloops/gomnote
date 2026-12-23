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

/** Pro features this build can run. One the server names and this build does not know is ignored. */
export const FEATURES = ["sync"] as const;
export type FeatureId = (typeof FEATURES)[number];
export type FeatureState = "locked" | "expired" | "available";

/** What the account may use: features, never a plan name. `until`: ISO time, null = no end; one that has passed stays listed. */
export interface Entitlements {
  features: { id: string; until: string | null }[];
}

/** What a sign-in or a refresh answers. The refresh token replaces the one before it; the access token lasts an hour. */
export interface CloudSession {
  accessToken: string;
  refreshToken: string;
  user: CloudUser;
  entitlements: Entitlements;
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
