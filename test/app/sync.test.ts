/** Turning sync on: several computers of one account against a stand-in for the server that can fail in every way. */
import { beforeEach, describe, expect, it } from "vitest";
import { MemorySlot } from "../../src/app/account.js";
import { CHECK_EVERY_MS, SyncService, type KeysView } from "../../src/app/sync.js";
import type { CloudClient, FeatureState, SyncOverview } from "../../src/core/cloud.js";
import { HttpError } from "../../src/core/errors.js";
import type { SyncStep } from "../../src/electron/ipc/views.js";

/** One account on the server. `current` of a device: by the token, which is the computer's name here. */
class Server {
  epoch: string | null = null;
  keys: SyncOverview["keys"] = null;
  devices: { id: string; name: string; token: string }[] = [];
  calls: string[] = [];
  n = 0;
  /** Runs before (then `now` is false) or after the server did what was asked: throw = no answer. */
  fault: ((call: string, done: boolean) => void) | null = null;

  private do<T>(call: string, run: () => T): Promise<T> {
    return Promise.resolve().then(() => {
      this.calls.push(call);
      this.fault?.(call, false);
      const r = run();
      this.fault?.(call, true);
      return structuredClone(r);
    });
  }
  private view = (token: string): SyncOverview => ({
    workspaceId: "ws1",
    epoch: this.epoch,
    keys: this.keys,
    devices: this.devices.map((d) => ({ id: d.id, name: d.name, lastSeen: "", current: d.token === token })),
  });
  client = {
    syncOverview: (t: string) => this.do("overview", () => this.view(t)),
    setSyncKeys: (t: string, k: { account: string; workspace: string }) =>
      this.do("keys", () => {
        if (this.keys) throw new HttpError(409, "x", "already_set_up");
        this.keys = { account: k.account, workspace: [{ version: 1, wrapped: k.workspace }] };
        this.epoch ??= `e${++this.n}`;
        return this.view(t);
      }),
    saveDevice: (token: string, d: { id: string; name: string }) =>
      this.do("device", () => {
        this.devices = [...this.devices.filter((x) => x.id !== d.id && x.token !== token), { ...d, token }];
      }),
    wipeSync: (_t: string, epoch: string) =>
      this.do("wipe", () => {
        if (epoch !== this.epoch) throw new HttpError(409, "x", "epoch_changed");
        this.keys = null;
        this.epoch = `e${++this.n}`;
      }),
  } as unknown as CloudClient;
}

let server: Server;
beforeEach(() => {
  server = new Server();
});

function computer(name: string, o: { slot?: MemorySlot; user?: string; feature?: FeatureState; folders?: string[] } = {}) {
  const account = {
    userId: (o.user ?? "u1") as string | null,
    features: { sync: o.feature ?? ("available" as FeatureState) },
    call: <T>(run: (t: string) => Promise<T>) => run(name),
  };
  const slot = o.slot ?? new MemorySlot();
  const logs: string[] = [];
  const views: KeysView[] = [];
  let asked: string | undefined;
  const s = new SyncService({
    account,
    client: server.client,
    origin: "https://x",
    slot,
    computerName: name,
    folders: () => o.folders ?? ["/data"],
    asked: { read: () => asked, write: (v) => (asked = v) },
    onChange: (v) => views.push(v),
    log: (m) => logs.push(m),
  });
  const saved = () =>
    JSON.parse(slot.get() ?? "null") as {
      accountKey: string;
      workspaceKeys: Record<string, string>;
      code: string;
      deviceId: string;
      epoch: string;
    } | null;
  return { s, account, slot, saved, logs, views };
}
const codeOf = (r: SyncStep) => {
  if (r.step !== "new-code") throw new Error(`expected a new code, got ${JSON.stringify(r)}`);
  return r.code;
};
async function first(name = "one") {
  const c = computer(name);
  const code = codeOf(await c.s.start());
  expect(await c.s.confirm()).toEqual({ step: "done" });
  return { ...c, code };
}
const offline = () => {
  throw new Error("fetch failed");
};

describe("turning on", () => {
  it("nothing reaches the server before the code is confirmed; then both computers hold the same keys", async () => {
    const a = computer("one");
    const code = codeOf(await a.s.start());
    expect(server.calls).toEqual(["overview"]);
    expect(a.saved()).toBeNull();
    expect(await a.s.confirm()).toEqual({ step: "done" });
    expect(a.s.view).toEqual({ state: "on", ask: false });

    const b = computer("two");
    expect(await b.s.start()).toEqual({ step: "enter-code" });
    expect(await b.s.enter(code.toLowerCase())).toEqual({ step: "done" });
    const [x, y] = [a.saved()!, b.saved()!];
    expect([y.accountKey, y.workspaceKeys, y.code]).toEqual([x.accountKey, x.workspaceKeys, code]);
    expect(x.deviceId).not.toBe(y.deviceId);
    expect(server.devices).toHaveLength(2);
    expect(b.s.code()).toBe(code);
  });

  it("the server and the log get neither the code, nor a key, nor the computer's name", async () => {
    const a = await first("An's computer");
    const seen = JSON.stringify([server.keys, server.devices.map((d) => d.name), a.logs]);
    for (const secret of [a.code, a.saved()!.accountKey, a.saved()!.workspaceKeys["1"], "An's", Buffer.from("An's").toString("base64")])
      expect(seen).not.toContain(secret);
  });

  it("a typing mistake is found without asking the server; another account's code changes nothing", async () => {
    const a = await first();
    const b = computer("two");
    server.calls = [];
    const typo = a.code.slice(0, -1) + (a.code.endsWith("0") ? "1" : "0");
    expect(await b.s.enter(typo)).toMatchObject({ step: "enter-code", error: expect.stringMatching(/typing mistake/) });
    expect(server.calls).toEqual([]);
    expect(await b.s.enter("0000-0000-0000-0000-0000-0000-0000")).toMatchObject({ error: expect.stringMatching(/not the recovery code/) });
    expect(b.saved()).toBeNull();
    expect(server.devices).toHaveLength(1);
  });

  it("closed before confirming: the next start makes another code", async () => {
    const a = computer("one");
    const code = codeOf(await a.s.start());
    a.s.cancel();
    expect(a.s.code()).toBeNull();
    expect((await a.s.confirm()).step).toBe("failed");
    expect(codeOf(await a.s.start())).not.toBe(code);
    expect(server.keys).toBeNull();
  });

  it("the answer to the confirmation is lost: trying again finishes with the same code", async () => {
    const a = computer("one");
    const code = codeOf(await a.s.start());
    server.fault = (call, done) => call === "keys" && done && offline();
    expect(await a.s.confirm()).toMatchObject({ step: "failed", error: expect.stringMatching(/try again/) });
    server.fault = null;
    expect(await a.s.confirm()).toEqual({ step: "done" });
    expect(await computer("two").s.enter(code)).toEqual({ step: "done" });
  });

  it("the computer could not be registered: not on; trying again finishes", async () => {
    const a = computer("one");
    await a.s.start();
    server.fault = (call) => call === "device" && offline();
    expect((await a.s.confirm()).step).toBe("failed");
    expect(a.s.view.state).toBe("off");
    server.fault = null;
    expect(await a.s.confirm()).toEqual({ step: "done" });
  });

  it("two computers at once: the second is asked for the first one's code", async () => {
    const a = computer("one");
    const b = computer("two");
    const code = codeOf(await a.s.start());
    await b.s.start();
    await a.s.confirm();
    expect(await b.s.confirm()).toMatchObject({ step: "enter-code", error: expect.stringMatching(/Another computer/) });
    expect(b.s.code()).toBeNull();
    expect(await b.s.enter(code)).toEqual({ step: "done" });
  });

  it("signed out while the server answered: nothing is kept", async () => {
    const a = computer("one");
    await a.s.start();
    server.fault = (call, done) => {
      if (call === "device" && done) a.account.userId = null;
    };
    expect((await a.s.confirm()).step).toBe("failed");
    expect(a.saved()).toBeNull();
  });

  it("without Pro says so; warns when another service syncs the folder", async () => {
    server.fault = () => {
      throw new HttpError(403, "x", "feature_required");
    };
    expect(await computer("one").s.start()).toMatchObject({ step: "failed", error: expect.stringMatching(/cannot use/) });
    server.fault = null;
    const r = await computer("one", { folders: ["/data", "/Users/an/Dropbox/notes"] }).s.start();
    expect(r).toMatchObject({ step: "new-code", cloudFolder: "Dropbox" });
  });
});

describe("later on", () => {
  it("started over with a new code: the other computer asks for it, and goes on", async () => {
    const a = await first();
    const b = computer("two");
    const code = codeOf(await b.s.startOver());
    expect(code).not.toBe(a.code);
    await a.s.check(); // between the two: the data is gone
    expect(a.s.view.state).toBe("off");
    await b.s.confirm();

    const c = computer("three");
    expect(await c.s.enter(a.code)).toMatchObject({ error: expect.stringMatching(/not the recovery code/) });
    expect(await c.s.enter(code)).toEqual({ step: "done" });
  });

  it("started over while this computer was off: its keys open nothing, the new code is needed", async () => {
    const a = await first();
    const b = computer("two");
    const code = codeOf(await b.s.startOver());
    await b.s.confirm();
    await a.s.check();
    expect(a.s.view).toEqual({ state: "needs-code", ask: false });
    expect(await a.s.enter(code)).toEqual({ step: "done" });
    expect(a.s.view.state).toBe("on");
  });

  it("only a new epoch (the server was restored): stays on with the same keys", async () => {
    const a = await first();
    const before = a.saved()!;
    server.epoch = "restored";
    await a.s.check();
    expect(a.saved()).toEqual({ ...before, epoch: "restored" });
  });

  it("offline, a server error or an odd answer never drops the keys", async () => {
    const a = await first();
    const before = a.slot.get();
    for (const f of [
      offline,
      () => {
        throw new HttpError(503, "x");
      },
      () => {
        throw new HttpError(401, "x");
      },
    ]) {
      server.fault = f;
      await a.s.check();
      expect(a.slot.get()).toBe(before);
      expect(a.s.view.state).toBe("on");
    }
  });

  it("starting over is refused when another computer already did", async () => {
    await first();
    const b = computer("two");
    server.fault = (call, done) => {
      if (call !== "wipe" || done) return;
      server.epoch = "other";
    };
    expect((await b.s.startOver()).step).toBe("failed");
    expect(server.keys).not.toBeNull();
  });

  it("signed out: off, and no contact; the same account again: on without the code", async () => {
    const a = await first();
    a.account.userId = null;
    server.calls = [];
    a.s.accountChanged();
    expect(a.s.view).toEqual({ state: "off", ask: false });
    a.account.userId = "u2";
    a.s.accountChanged();
    expect(a.s.view.state).toBe("off");
    expect(server.calls).toEqual([]);
    a.account.userId = "u1";
    a.s.accountChanged();
    expect(a.s.view.state).toBe("on");
  });

  it("checks at most every 10 minutes, however often the account changes", async () => {
    const a = await first();
    server.calls = [];
    for (let i = 0; i < 5; i++) a.s.accountChanged();
    await new Promise((r) => setTimeout(r, 5));
    expect(server.calls).toEqual(["overview"]);
    expect(CHECK_EVERY_MS).toBe(600_000);
  });

  it("an app home copied to another computer, where the keys cannot be decrypted, becomes a computer of its own", async () => {
    const a = await first();
    const copy = computer("copy", { slot: new MemorySlot() });
    await copy.s.enter(a.code);
    await a.s.check();
    expect(server.devices).toHaveLength(2);
    expect(a.saved()!.deviceId).not.toBe(copy.saved()!.deviceId);
  });
});

describe("asking once", () => {
  it("only when signed in, with the feature, and not on yet; never again after the question", async () => {
    expect(computer("x", { feature: "locked" }).s.view.ask).toBe(false);
    expect(computer("x", { feature: "expired" }).s.view.ask).toBe(false);
    const a = computer("one");
    expect(a.s.view.ask).toBe(true);
    a.s.asked();
    expect(a.s.view.ask).toBe(false);
    a.account.userId = "u2";
    a.s.accountChanged();
    expect(a.s.view.ask).toBe(true);
    a.account.userId = null;
    expect(a.s.view.ask).toBe(false);
  });
});
