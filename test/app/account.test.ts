/** Sign-in with the real loopback listener and HTTP client against a small stand-in for the server. */
import http from "node:http";
import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { cloudOrigin, HttpCloudClient } from "../../src/adapters/cloud/client.js";
import { listenForCallback } from "../../src/adapters/cloud/loopback.js";
import { AccountService, MemorySlot } from "../../src/app/account.js";
import type { AccountView } from "../../src/electron/ipc/views.js";

const USER = { id: "u1", email: "an@example.com", name: "An" };
const servers: http.Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

type Reply = { status: number; body: unknown };
async function setup(
  o: { browser?: (u: URL) => Promise<unknown>; reply?: (path: string) => Reply | Promise<Reply>; timeoutMs?: number } = {},
) {
  const calls: { path: string; body: Record<string, string> }[] = [];
  let n = 0;
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    calls.push({ path: req.url!, body: JSON.parse(raw) });
    const r = (await o.reply?.(req.url!)) ?? { status: 200, body: { refreshToken: `r${++n}`, user: USER, later: 1 } };
    res.writeHead(r.status, { "Content-Type": "application/json" }).end(JSON.stringify(r.body));
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const slot = new MemorySlot();
  const views: AccountView[] = [];
  const logs: string[] = [];
  const opened: URL[] = [];
  let finished = 0;
  const make = (at = origin) =>
    new AccountService({
      client: new HttpCloudClient(at, { version: "0.1.0" }),
      origin: at,
      slot,
      listen: listenForCallback,
      openBrowser: async (url) => {
        opened.push(new URL(url));
        void (o.browser ?? approve)(new URL(url));
      },
      onChange: (v, f) => {
        views.push(v);
        if (f) finished++;
      },
      log: (m) => logs.push(m),
      timeoutMs: o.timeoutMs,
    });
  return { a: make(), make, slot, views, calls, logs, opened, origin, finished: () => finished };
}

const back = (u: URL, q: Record<string, string>) =>
  fetch(`${u.searchParams.get("redirect_uri")}?${new URLSearchParams({ state: u.searchParams.get("state")!, ...q })}`);
const approve = (u: URL) => back(u, { code: "c1" });
const waitFor = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(ok()).toBe(true);
};
const signedIn = { state: "signed-in", email: USER.email, name: USER.name, error: null };

describe("sign in", () => {
  it("goes through the browser and proves with PKCE that this app started it", async () => {
    const s = await setup();
    await s.a.signIn();
    expect(s.views).toEqual([{ state: "signing-in", error: null }, signedIn]);
    expect(s.finished()).toBe(1);
    expect(s.calls[0]!.path).toBe("/v1/auth/token");
    const { code, codeVerifier } = s.calls[0]!.body;
    expect(code).toBe("c1");
    expect(createHash("sha256").update(codeVerifier!).digest("base64url")).toBe(s.opened[0]!.searchParams.get("code_challenge"));
    expect(JSON.parse(s.slot.get()!)).toEqual({ origin: s.origin, refreshToken: "r1", user: USER });
    expect(s.logs.join()).not.toMatch(/r1|c1|an@/);
  });

  it("ignores a callback with another state, then closes its port after the right one", async () => {
    const statuses: number[] = [];
    let uri = "";
    const s = await setup({
      browser: async (u) => {
        uri = u.searchParams.get("redirect_uri")!;
        statuses.push((await back(u, { state: "x", code: "evil" })).status, (await fetch(new URL("/favicon.ico", uri))).status);
        const page = await approve(u);
        statuses.push(page.status);
      },
    });
    await s.a.signIn();
    await waitFor(() => statuses.length === 3);
    expect(statuses).toEqual([404, 404, 200]);
    expect(s.calls.map((c) => c.body.code)).toEqual(["c1"]);
    await expect(fetch(uri)).rejects.toThrow();
  });

  it("refusing at Google is not an error; a failure or a timeout is", async () => {
    const no = await setup({ browser: (u) => back(u, { error: "access_denied" }) });
    await no.a.signIn();
    expect(no.a.view).toEqual({ state: "signed-out", error: null });
    const failed = await setup({ browser: (u) => back(u, { error: "failed" }) });
    await failed.a.signIn();
    expect(failed.a.view.error).toMatch(/Could not sign in/);
    const slow = await setup({ browser: async () => {}, timeoutMs: 20 });
    await slow.a.signIn();
    expect(slow.a.view.error).toMatch(/took too long/);
    expect(slow.finished()).toBe(0);
    const refused = await setup({ reply: () => ({ status: 400, body: { error: { code: "invalid_code", message: "x" } } }) });
    await refused.a.signIn();
    expect(refused.a.view).toMatchObject({ state: "signed-out", error: expect.stringMatching(/Could not sign in/) });
    expect(refused.slot.get()).toBeNull();
  });

  it("can be cancelled, and started again", async () => {
    let approveNow = false;
    const s = await setup({ browser: async (u) => (approveNow ? approve(u) : undefined) });
    const first = s.a.signIn();
    await waitFor(() => s.opened.length === 1);
    s.a.cancelSignIn();
    await first;
    expect(s.a.view).toEqual({ state: "signed-out", error: null });
    approveNow = true;
    await s.a.signIn();
    expect(s.a.view).toEqual(signedIn);
  });

  it("cancelled while the server answers: stays signed out, and ends that session", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => {
      release = r;
    });
    const s = await setup({
      reply: async (p) => {
        if (p === "/v1/auth/token") await held;
        return { status: 200, body: { refreshToken: "late", user: USER } };
      },
    });
    const run = s.a.signIn();
    await waitFor(() => s.calls.length === 1);
    s.a.cancelSignIn();
    release();
    await run;
    expect(s.a.view.state).toBe("signed-out");
    expect(s.slot.get()).toBeNull();
    expect(s.calls[1]).toEqual({ path: "/v1/auth/signout", body: { refreshToken: "late" } });
  });
});

describe("saved session", () => {
  const save = (s: Awaited<ReturnType<typeof setup>>, origin = s.origin) =>
    s.slot.set(JSON.stringify({ origin, refreshToken: "old", user: { ...USER, name: "Before" } }));

  it("signed out: the server is never contacted", async () => {
    const s = await setup();
    await s.a.restore();
    await s.a.signOut();
    expect(s.calls).toEqual([]);
  });

  it("signs in at launch at once, then takes the server's answer and the new token", async () => {
    const s = await setup();
    save(s);
    await s.a.restore();
    expect(s.views).toEqual([{ ...signedIn, name: "Before" }, signedIn]);
    expect(s.calls).toEqual([{ path: "/v1/auth/refresh", body: { refreshToken: "old" } }]);
    expect(JSON.parse(s.slot.get()!).refreshToken).toBe("r1");
  });

  it("stays signed in when the server is down; an ended session signs out", async () => {
    const down = await setup({ reply: () => ({ status: 503, body: "x" }) });
    save(down);
    await down.a.restore();
    expect(down.a.view.state).toBe("signed-in");
    expect(JSON.parse(down.slot.get()!).refreshToken).toBe("old");
    const ended = await setup({ reply: () => ({ status: 401, body: { error: { code: "unauthorized", message: "x" } } }) });
    save(ended);
    await ended.a.restore();
    expect(ended.a.view).toMatchObject({ state: "signed-out", error: expect.stringMatching(/session has ended/) });
    expect(ended.slot.get()).toBeNull();
  });

  it("a session of another server is not used", async () => {
    const s = await setup();
    save(s, "https://api.example.com");
    await s.a.restore();
    expect(s.a.view.state).toBe("signed-out");
    expect(s.calls).toEqual([]);
  });

  it("signs out here even when the server cannot be told", async () => {
    const s = await setup({ reply: () => ({ status: 500, body: null }) });
    save(s);
    await s.a.restore();
    await s.a.signOut();
    expect(s.a.view).toEqual({ state: "signed-out", error: null });
    expect(s.slot.get()).toBeNull();
    expect(s.calls.at(-1)).toEqual({ path: "/v1/auth/signout", body: { refreshToken: "old" } });
  });
});

it("cloudOrigin: https, or this computer", () => {
  expect(cloudOrigin("https://api.gomnote.app/")).toBe("https://api.gomnote.app");
  expect(cloudOrigin("http://localhost:8787")).toBe("http://localhost:8787");
  expect(() => cloudOrigin("http://api.gomnote.app")).toThrow(/https/);
});
