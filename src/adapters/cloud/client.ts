/** HTTP client of the project's server. Sends the app name and version, and what each call names; nothing else. */
import { APP } from "../../core/app.js";
import type { CloudClient, CloudSession, CloudUser, Profile } from "../../core/cloud.js";
import { HttpError } from "../../core/errors.js";
import { cloudErrorSchema, cloudSessionSchema, cloudUserSchema } from "../../core/schema/cloud.js";

/** The server's origin, checked: https, or this computer (development). Tokens go there, so never plain http elsewhere. */
export function cloudOrigin(raw: string): string {
  const u = new URL(raw);
  const local = u.hostname === "127.0.0.1" || u.hostname === "localhost";
  if (u.protocol !== "https:" && !(local && u.protocol === "http:")) throw new Error(`${raw}: the cloud server must use https`);
  return u.origin;
}

export class HttpCloudClient implements CloudClient {
  constructor(
    private readonly origin: string,
    private readonly o: { version: string; timeoutMs?: number },
  ) {}

  signInUrl(o: { redirectUri: string; challenge: string; state: string }): string {
    const q = new URLSearchParams({ redirect_uri: o.redirectUri, code_challenge: o.challenge, state: o.state });
    return `${this.origin}/v1/auth/google/start?${q}`;
  }

  async exchangeCode(code: string, verifier: string): Promise<CloudSession> {
    return cloudSessionSchema.parse(await this.post("/v1/auth/token", { code, codeVerifier: verifier }));
  }

  async refresh(refreshToken: string): Promise<CloudSession> {
    return cloudSessionSchema.parse(await this.post("/v1/auth/refresh", { refreshToken }));
  }

  async signOut(refreshToken: string): Promise<void> {
    await this.post("/v1/auth/signout", { refreshToken });
  }

  async updateProfile(accessToken: string, p: Partial<Profile>): Promise<CloudUser> {
    return cloudUserSchema.parse(await this.send("PATCH", "/v1/me", p, accessToken)).user;
  }

  private post(path: string, body: Record<string, string>): Promise<unknown> {
    return this.send("POST", path, body);
  }

  private async send(method: string, path: string, body: object, accessToken?: string): Promise<unknown> {
    const res = await fetch(this.origin + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        "User-Agent": `${APP.name}/${this.o.version}`,
        ...(accessToken && { Authorization: `Bearer ${accessToken}` }),
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(this.o.timeoutMs ?? 15_000),
    });
    const data: unknown = await res.json().catch(() => null);
    if (res.ok) return data;
    const e = cloudErrorSchema.safeParse(data);
    throw new HttpError(res.status, e.success ? `${e.data.error.code}: ${e.data.error.message}` : `${path}: HTTP ${res.status}`);
  }
}
