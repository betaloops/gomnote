/** HTTP client of the project's server. Sends the app name and version, and what each call names; nothing else. */
import { APP } from "../../core/app.js";
import type {
  CloudClient,
  CloudForm,
  CloudModel,
  CloudSession,
  CloudUser,
  Feedback,
  FetchedParts,
  ItemOp,
  PartWrite,
  Profile,
  SyncChanges,
  SyncItem,
  SyncOverview,
} from "../../core/cloud.js";
import { HttpError } from "../../core/errors.js";
import {
  cloudErrorSchema,
  cloudSessionSchema,
  cloudUserSchema,
  fetchedHeaderSchema,
  itemChangedSchema,
  llmModelsSchema,
  partWrittenSchema,
  syncChangesSchema,
  syncOverviewSchema,
} from "../../core/schema/cloud.js";

/** An upload may take this long, plus its size at a slow connection's speed. */
const UPLOAD_MS = 60_000;
const SLOW_BYTES_PER_MS = 20;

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

  async sendFeedback(f: Feedback): Promise<void> {
    await this.send("POST", "/v1/feedback", f);
  }

  async updateProfile(accessToken: string, p: Partial<Profile>): Promise<CloudUser> {
    return cloudUserSchema.parse(await this.send("PATCH", "/v1/me", p, accessToken)).user;
  }

  async syncOverview(accessToken: string): Promise<SyncOverview> {
    return syncOverviewSchema.parse(await this.send("GET", "/v1/sync", undefined, accessToken));
  }

  async setSyncKeys(accessToken: string, keys: { account: string; code: string; workspace: string }): Promise<SyncOverview> {
    return syncOverviewSchema.parse(await this.send("POST", "/v1/sync/keys", keys, accessToken));
  }

  async changeSyncCode(accessToken: string, keys: { account: string; code: string; was: string }): Promise<void> {
    await this.send("PUT", "/v1/sync/code", keys, accessToken);
  }

  async saveDevice(accessToken: string, d: { id: string; name: string }): Promise<void> {
    await this.send("PUT", "/v1/sync/device", d, accessToken);
  }

  async removeDevice(accessToken: string, id: string): Promise<void> {
    await this.send("DELETE", `/v1/sync/device?${new URLSearchParams({ id })}`, undefined, accessToken);
  }

  async wipeSync(accessToken: string, epoch: string): Promise<void> {
    await this.send("DELETE", `/v1/sync?${new URLSearchParams({ epoch })}`, undefined, accessToken);
  }

  async syncChanges(accessToken: string, after: number): Promise<SyncChanges> {
    return syncChangesSchema.parse(await this.send("GET", `/v1/sync/changes?after=${after}`, undefined, accessToken));
  }

  /** Answer: 4 bytes (big endian) = length of a JSON header, the header, then the contents one after the other. */
  async fetchParts(accessToken: string, parts: { item: string; part: string; revision: number }[]): Promise<FetchedParts> {
    const all = await this.download("/v1/sync/fetch", { parts }, accessToken);
    const from = 4 + (all.length < 4 ? 0 : new DataView(all.buffer, all.byteOffset).getUint32(0));
    if (all.length < Math.max(4, from)) throw new Error("/v1/sync/fetch: the answer broke off");
    const h = fetchedHeaderSchema.parse(JSON.parse(new TextDecoder().decode(all.subarray(4, from))));
    let at = from;
    const got = h.parts.map(({ i, size, keyVersion }) => ({ i, keyVersion, content: all.subarray(at, (at += size)) }));
    if (at !== all.length) throw new Error("/v1/sync/fetch: the answer broke off");
    return { ...h, parts: got };
  }

  async putPart(accessToken: string, w: PartWrite, content: Uint8Array): Promise<{ revision: number; seq: number }> {
    const q = new URLSearchParams({
      item: w.item,
      part: w.part,
      base: String(w.base),
      epoch: w.epoch,
      key: String(w.keyVersion),
      write: w.writeId,
    });
    const res = await fetch(`${this.origin}/v1/sync/part?${q}`, {
      ...this.request("PUT", accessToken, "application/octet-stream"),
      body: content as Uint8Array<ArrayBuffer>,
      signal: AbortSignal.timeout(UPLOAD_MS + Math.ceil(content.length / SLOW_BYTES_PER_MS)),
    });
    return partWrittenSchema.parse(await this.answer(res, "/v1/sync/part"));
  }

  async changeItem(accessToken: string, o: { item: string; op: ItemOp; epoch: string; seen: number }): Promise<SyncItem | null> {
    return itemChangedSchema.parse(await this.send("POST", "/v1/sync/item", o, accessToken)).item;
  }

  async llmModels(accessToken: string): Promise<CloudModel[]> {
    return llmModelsSchema.parse(await this.send("GET", "/v1/llm/models", undefined, accessToken)).models;
  }

  /** Minutes long: `signal` ends it, there is no timeout here. */
  async completeLlm(accessToken: string, request: string, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const path = "/v1/llm/complete";
    const res = await fetch(this.origin + path, { ...this.request("POST", accessToken, "application/json"), body: request, signal });
    if (!res.ok || !res.body) return (await this.answer(res, path)) as never;
    return res.body;
  }

  async speechModels(accessToken: string): Promise<CloudModel[]> {
    try {
      return llmModelsSchema.parse(await this.send("GET", "/v1/speech/models", undefined, accessToken)).models;
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) return []; // a server from before
      throw e;
    }
  }

  async transcribe(accessToken: string, form: CloudForm, signal: AbortSignal): Promise<unknown> {
    const path = "/v1/speech/transcribe";
    const res = await fetch(this.origin + path, {
      ...this.request("POST", accessToken, form.type),
      body: form.body as Uint8Array<ArrayBuffer>,
      signal,
    });
    return this.answer(res, path);
  }

  private post(path: string, body: Record<string, string>): Promise<unknown> {
    return this.send("POST", path, body);
  }

  private request(method: string, accessToken: string | undefined, type?: string): RequestInit {
    return {
      method,
      headers: {
        ...(type && { "Content-Type": type }),
        "User-Agent": `${APP.name}/${this.o.version}`,
        ...(accessToken && { Authorization: `Bearer ${accessToken}` }),
      },
      redirect: "error",
    };
  }

  private async send(method: string, path: string, body: object | undefined, accessToken?: string): Promise<unknown> {
    const res = await fetch(this.origin + path, {
      ...this.request(method, accessToken, body && "application/json"),
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(this.o.timeoutMs ?? 15_000),
    });
    return this.answer(res, path);
  }

  /** Megabytes on a slow connection: gives up when nothing arrives for a while, not after a fixed time. */
  private async download(path: string, body: object, accessToken: string): Promise<Uint8Array> {
    const stop = new AbortController();
    const idle = () => setTimeout(() => stop.abort(new Error(`${path}: nothing arrives any more`)), this.o.timeoutMs ?? 15_000);
    let timer = idle();
    try {
      const res = await fetch(this.origin + path, {
        ...this.request("POST", accessToken, "application/json"),
        body: JSON.stringify(body),
        signal: stop.signal,
      });
      if (!res.ok || !res.body) return (await this.answer(res, path)) as never;
      const chunks: Uint8Array[] = [];
      for await (const c of res.body) {
        clearTimeout(timer);
        timer = idle();
        chunks.push(c);
      }
      return new Uint8Array(Buffer.concat(chunks));
    } finally {
      clearTimeout(timer);
    }
  }

  private async answer(res: Response, path: string): Promise<unknown> {
    const data: unknown = await res.json().catch(() => null);
    if (res.ok) return data;
    const e = cloudErrorSchema.safeParse(data);
    if (!e.success) throw new HttpError(res.status, `${path.split("?")[0]}: HTTP ${res.status}`);
    throw new HttpError(res.status, `${e.data.error.code}: ${e.data.error.message}`, e.data.error.code);
  }
}
