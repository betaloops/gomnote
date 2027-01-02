/** Sign-in with the real loopback listener and HTTP client against a small stand-in for the server. */
import http from "node:http";
import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { cloudOrigin, HttpCloudClient } from "../../src/adapters/cloud/client.js";
import { listenForCallback } from "../../src/adapters/cloud/loopback.js";
import { AccountService, MemorySlot } from "../../src/app/account.js";
import type { Entitlements, Profile } from "../../src/core/cloud.js";
import { HttpError } from "../../src/core/errors.js";
import type { AccountView } from "../../src/electron/ipc/views.js";

const USER = { id: "u1", email: "an@example.com", name: "An", about: "" };
const servers: http.Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

type Reply = { status: number; body: unknown };
async function setup(
  o: {
    browser?: (u: URL) => Promise<unknown>;
    reply?: (path: string, body: Record<string, string>) => Reply | undefined | Promise<Reply | undefined>;
    timeoutMs?: number;
    profile?: Partial<Profile>;
  } = {},
) {
  const calls: { path: string; body: Record<string, string> }[] = [];
  const auth: (string | undefined)[] = [];
  /** The account on the server, and the profile on this computer. */
  const user = { ...USER };
  const entitlements: Entitlements = { features: [] };
  const local: Profile = { name: "", about: "", ...o.profile };
  let n = 0;
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const body = JSON.parse(raw) as Record<string, string>;
    calls.push({ path: req.url!, body });
    auth.push(req.headers.authorization);
    let r = await o.reply?.(req.url!, body);
    if (!r && req.method === "PATCH") r = { status: 200, body: { user: Object.assign(user, body) } };
    r ??= { status: 200, body: { accessToken: `a${++n}`, refreshToken: `r${n}`, user, entitlements, later: 1 } };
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
      profile: {
        get value() {
          return { ...local };
        },
        set: (p) => Object.assign(local, p),
      },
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
  return { a: make(), make, slot, user, entitlements, local, auth, views, calls, logs, opened, origin, finished: () => finished };
}

const back = (u: URL, q: Record<string, string>) =>
  fetch(`${u.searchParams.get("redirect_uri")}?${new URLSearchParams({ state: u.searchParams.get("state")!, ...q })}`);
const approve = (u: URL) => back(u, { code: "c1" });
const waitFor = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(ok()).toBe(true);
};
const signedIn = { state: "signed-in", email: USER.email, unsynced: false, error: null, proUntil: null, greet: { trialDays: null } };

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
    expect(JSON.parse(s.slot.get()!)).toEqual({ origin: s.origin, refreshToken: "r1", user: USER, entitlements: { features: [] } });
    expect(s.logs.join()).not.toMatch(/r1|c1|an@/);
  });

  it("opens the page where the user chooses how, in the app's language", async () => {
    const s = await setup();
    await s.a.signIn();
    expect(s.opened.map((u) => [u.pathname, u.searchParams.get("lang")])).toEqual([["/v1/auth/start", "en"]]);
  });

  it("asked again while the browser is open: starts over, and only the new one counts", async () => {
    const s = await setup({ browser: async () => {} });
    const first = s.a.signIn();
    await waitFor(() => s.opened.length === 1);
    const second = s.a.signIn();
    await waitFor(() => s.opened.length === 2);
    await first;
    expect(s.a.view.state).toBe("signing-in");
    await expect(approve(s.opened[0]!)).rejects.toThrow();
    await approve(s.opened[1]!);
    await second;
    expect(s.a.view).toEqual(signedIn);
    expect(s.views.slice(0, -1).every((v) => v.state === "signing-in")).toBe(true);
  });

  it("says once that Pro to try started, and when it ends; not again at the next launch", async () => {
    const until = "2099-01-09T17:00:00.000Z";
    const features = ["sync", "llm"].map((id) => ({ id, until }));
    const s = await setup({
      reply: (path) => {
        const body = { accessToken: "a", refreshToken: "r", user: USER, entitlements: { features } };
        return { status: 200, body: path === "/v1/auth/token" ? { ...body, trialStarted: { days: 7, until } } : body };
      },
    });
    await s.a.signIn();
    expect(s.a.view).toEqual({ ...signedIn, proUntil: until, greet: { trialDays: 7 } });
    await s.a.sync();
    expect(s.a.view).toMatchObject({ greet: { trialDays: 7 } }); // not told yet: a meeting is being recorded
    s.a.greeted();
    expect(s.views.at(-1)).toEqual({ ...signedIn, proUntil: until, greet: null });
    const next = s.make();
    await next.restore();
    expect(next.view).toEqual({ ...signedIn, proUntil: until, greet: null });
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
        return { status: 200, body: { accessToken: "a", refreshToken: "late", user: USER, entitlements: { features: [] } } };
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
    expect(s.views).toEqual([
      { ...signedIn, greet: null },
      { ...signedIn, greet: null },
    ]);
    expect(s.local).toEqual({ name: "An", about: "" });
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
    expect([ended.a.lapsed, down.a.lapsed]).toEqual([true, false]);
    await ended.a.signOut();
    expect(ended.a.lapsed).toBe(false);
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

describe("profile", () => {
  const signedInSetup = async (o: Parameters<typeof setup>[0] = {}) => {
    const s = await setup(o);
    await s.a.signIn();
    await s.a.sync();
    s.calls.length = s.auth.length = 0;
    return s;
  };

  it("at sign-in the account's values win; what it lacks comes from this computer", async () => {
    const s = await setup({ profile: { name: "Anh An", about: "Vận hành" } });
    await s.a.signIn();
    expect(s.local).toEqual({ name: "An", about: "Vận hành" });
    await s.a.sync();
    expect(s.user).toMatchObject({ name: "An", about: "Vận hành" });
    expect(s.calls.filter((c) => c.path === "/v1/me").map((c) => c.body)).toEqual([{ about: "Vận hành" }]);
    s.calls.length = 0;
    await s.a.signOut();
    expect(s.local).toEqual({ name: "An", about: "Vận hành" });

    const other = await setup({ profile: { about: "Của máy này" } });
    other.user.about = "Của tài khoản";
    await other.a.signIn();
    expect(other.local.about).toBe("Của tài khoản");
    expect(other.calls.map((c) => c.path)).toEqual(["/v1/auth/token"]);
  });

  it("an edit goes to the account with a fresh access token; clearing a field too", async () => {
    const s = await signedInSetup({ profile: { about: "Cũ" } });
    s.local.about = "";
    s.a.profileEdited({ about: "" });
    await s.a.sync();
    expect(s.calls[1]).toEqual({ path: "/v1/me", body: { about: "" } });
    expect(s.auth[1]).toMatch(/^Bearer a\d+$/);
    expect(s.user.about).toBe("");
    expect(s.local.about).toBe("");
    expect(s.slot.get()).not.toMatch(/pending|accessToken/);
  });

  it("takes a change made on another computer", async () => {
    const s = await signedInSetup();
    s.user.name = "An Nguyễn";
    await s.a.sync();
    expect(s.local.name).toBe("An Nguyễn");
  });

  it("an edit made offline is kept, shown as not synced, and sent after a restart", async () => {
    let down = false;
    const s = await signedInSetup({ reply: () => (down ? { status: 503, body: null } : undefined) });
    down = true;
    s.local.name = "Ánh";
    s.a.profileEdited({ name: "Ánh" });
    await s.a.sync();
    expect(s.a.view).toEqual({ ...signedIn, unsynced: true });
    down = false;
    const again = s.make();
    await again.restore();
    expect(s.user.name).toBe("Ánh");
    expect(s.local.name).toBe("Ánh");
    expect(again.view).toEqual({ ...signedIn, greet: null });
  });

  it("edited again while being sent: the later value stays and is sent too", async () => {
    let edit: (() => void) | null = null;
    const s = await signedInSetup({
      reply: (p) => {
        if (p === "/v1/me") {
          edit?.();
          edit = null;
        }
        return undefined;
      },
    });
    edit = () => {
      s.local.name = "Hai";
      s.a.profileEdited({ name: "Hai" });
    };
    s.local.name = "Một";
    s.a.profileEdited({ name: "Một" });
    await s.a.sync();
    expect(s.local.name).toBe("Hai");
    await s.a.sync();
    expect(s.user.name).toBe("Hai");
    expect(s.local.name).toBe("Hai");
  });

  it("signed out: an edit contacts no server", async () => {
    const s = await setup();
    s.a.profileEdited({ name: "An" });
    await s.a.sync();
    expect(s.calls).toEqual([]);
  });

  it("never runs two refreshes at once", async () => {
    let running = 0;
    let most = 0;
    const s = await signedInSetup({
      reply: async () => {
        most = Math.max(most, ++running);
        await new Promise((r) => setTimeout(r, 5));
        running--;
        return undefined;
      },
    });
    await Promise.all([s.a.sync(), s.a.sync(), s.a.sync()]);
    expect(most).toBe(1);
    expect(s.calls).toHaveLength(3);
  });
});

describe("Pro features", () => {
  const pro = { features: [{ id: "sync", until: null }] };

  it("locked until signed in to an account that has them; locked again after sign-out", async () => {
    const s = await setup();
    Object.assign(s.entitlements, pro);
    expect(s.a.features).toMatchObject({ sync: "locked" });
    await s.a.signIn();
    expect(s.a.features).toMatchObject({ sync: "available" });
    await s.a.signOut();
    expect(s.a.features).toMatchObject({ sync: "locked" });
  });

  it("offline after a restart: the server's last answer still counts, until its end date", async () => {
    let down = false;
    const s = await setup({ reply: () => (down ? { status: 503, body: null } : undefined) });
    s.entitlements.features = [{ id: "sync", until: new Date(Date.now() + 60_000).toISOString() }];
    await s.a.signIn();
    down = true;
    const again = s.make();
    await again.restore();
    expect(again.features).toMatchObject({ sync: "available" });
    const saved = JSON.parse(s.slot.get()!);
    saved.entitlements.features[0].until = new Date(Date.now() - 1).toISOString();
    s.slot.set(JSON.stringify(saved));
    const late = s.make();
    await late.restore();
    expect(late.features).toMatchObject({ sync: "expired" });
  });

  it("back from the website after Upgrade: asks the server again; otherwise coming back asks nothing", async () => {
    const s = await setup();
    await s.a.signIn();
    s.calls.length = 0;
    s.a.focused();
    await new Promise((r) => setTimeout(r, 20));
    expect(s.calls).toEqual([]);
    Object.assign(s.entitlements, pro);
    s.a.upgradeOpened();
    s.a.focused();
    await waitFor(() => s.a.features.sync === "available");
  });

  it("taken back on the server: locked at the next sync", async () => {
    const s = await setup();
    Object.assign(s.entitlements, pro);
    await s.a.signIn();
    s.entitlements.features = [];
    await s.a.sync();
    expect(s.a.features).toMatchObject({ sync: "locked" });
  });
});

describe("requests of a feature", () => {
  const bearer = (s: Awaited<ReturnType<typeof setup>>) => s.auth.filter((_, i) => s.calls[i]!.path === "/v1/me");
  const ask = (s: Awaited<ReturnType<typeof setup>>) =>
    s.a.call((t) => new HttpCloudClient(s.origin, { version: "x" }).updateProfile(t, { name: "An" }));

  it("use the access token until it is refused, then refresh once", async () => {
    let refuse = false;
    const s = await setup({
      reply: (p) => {
        if (p !== "/v1/me" || !refuse) return undefined;
        refuse = false;
        return { status: 401, body: { error: { code: "unauthorized", message: "x" } } };
      },
    });
    await s.a.signIn();
    await ask(s);
    await ask(s);
    expect(bearer(s)).toEqual(["Bearer a1", "Bearer a1"]);
    refuse = true;
    await ask(s);
    expect(bearer(s).slice(2)).toEqual(["Bearer a1", "Bearer a2"]);
    expect(s.calls.filter((c) => c.path === "/v1/auth/refresh")).toHaveLength(1);
  });

  /** Like the server: a session has one access token, each refresh ends the one before. */
  const oneToken = async () => {
    let valid = "";
    let n = 0;
    const s = await setup();
    const slow = () => new Promise((r) => setTimeout(r, 5));
    const refreshes = () => n;
    const client = {
      refresh: async () => {
        await slow();
        valid = `t${++n}`;
        const accessToken = valid;
        await slow();
        return { accessToken, refreshToken: `r${n}`, user: USER, entitlements: { features: [] } };
      },
    } as unknown as HttpCloudClient;
    const slot = new MemorySlot();
    slot.set(JSON.stringify({ origin: s.origin, refreshToken: "r0", user: USER }));
    const start = (onChange: () => void) =>
      new AccountService({
        client,
        origin: s.origin,
        slot,
        profile: { value: { name: "", about: "" }, set: () => {} },
        listen: listenForCallback,
        openBrowser: async () => {},
        onChange,
        log: () => {},
      });
    const request = async (t: string) => {
      await slow();
      if (t !== valid) throw new HttpError(401, "unauthorized: Sign in first");
      return t;
    };
    return { start, request, refreshes };
  };

  it("several at launch share one refresh, none is refused", async () => {
    const s = await oneToken();
    let asked: Promise<string[]> | null = null;
    const a = s.start(() => {
      asked ??= Promise.all([a.call(s.request), Promise.resolve().then(() => a.call(s.request)), a.call(s.request)]);
    });
    await a.restore();
    expect(await asked).toEqual(["t1", "t1", "t1"]);
    expect(s.refreshes()).toBe(1);
  });

  it("refused because a sync replaced the token under way: goes again with the new one", async () => {
    const s = await oneToken();
    const a = s.start(() => {});
    await a.restore();
    const used: string[] = [];
    const r = await a.call(async (t) => {
      used.push(t);
      if (used.length < 3) await a.sync(); // also while it goes again
      return s.request(t);
    });
    expect(used).toEqual(["t1", "t2", "t3"]);
    expect(r).toBe("t3");
    expect(s.refreshes()).toBe(3);
  });

  it("always refused: gives up", async () => {
    const s = await oneToken();
    const a = s.start(() => {});
    await a.restore();
    let n = 0;
    const refused = a.call(async () => {
      n++;
      throw new HttpError(401, "x");
    });
    await expect(refused).rejects.toMatchObject({ status: 401 });
    expect(n).toBe(3);
  });

  it("signed out: no contact; offline: fails, still signed in", async () => {
    let down = false;
    const s = await setup({ reply: () => (down ? { status: 503, body: null } : undefined) });
    await expect(ask(s)).rejects.toMatchObject({ status: 401 });
    expect(s.calls).toEqual([]);
    await s.a.signIn();
    const again = s.make();
    down = true;
    await again.restore();
    await expect(again.call(async () => 1)).rejects.toThrow(/refreshed/);
    expect(again.view.state).toBe("signed-in");
  });

  it("403: asks again what the account may use, so the lock shows", async () => {
    const s = await setup({
      reply: (p) => (p === "/v1/me" ? { status: 403, body: { error: { code: "feature_required", message: "x" } } } : undefined),
    });
    s.entitlements.features = [{ id: "sync", until: null }];
    await s.a.signIn();
    s.entitlements.features = [];
    await expect(ask(s)).rejects.toMatchObject({ status: 403, code: "feature_required" });
    await waitFor(() => s.a.features.sync === "locked");
  });
});

it("cloudOrigin: https, or this computer", () => {
  expect(cloudOrigin("https://notes.gomnote.app/")).toBe("https://notes.gomnote.app");
  expect(cloudOrigin("http://localhost:8787")).toBe("http://localhost:8787");
  expect(() => cloudOrigin("http://notes.gomnote.app")).toThrow(/https/);
});
