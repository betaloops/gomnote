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
    setSyncKeys: (t: string, k: { account: string; code: string; workspace: string }) =>
      this.do("keys", () => {
        if (this.keys) throw new HttpError(409, "x", "already_set_up");
        this.keys = { account: k.account, code: k.code, workspace: [{ version: 1, wrapped: k.workspace }] };
        this.epoch ??= `e${++this.n}`;
        return this.view(t);
      }),
    saveDevice: (token: string, d: { id: string; name: string }) =>
      this.do("device", () => {
        this.devices = [...this.devices.filter((x) => x.id !== d.id && x.token !== token), { ...d, token }];
      }),
    changeSyncCode: (_t: string, k: { account: string; code: string; was: string }) =>
      this.do("code", () => {
        if (!this.keys || ![k.was, k.account].includes(this.keys.account)) throw new HttpError(409, "x", "conflict");
        Object.assign(this.keys, { account: k.account, code: k.code });
      }),
    removeDevice: (_t: string, id: string) =>
      this.do("remove", () => {
        this.devices = this.devices.filter((x) => x.id !== id);
      }),
    wipeSync: (_t: string, epoch: string) =>
      this.do("wipe", () => {
        if (epoch !== this.epoch) throw new HttpError(409, "x", "epoch_changed");
        this.keys = null;
        this.devices = [];
        this.epoch = `e${++this.n}`;
      }),
  } as unknown as CloudClient;
}

let server: Server;
beforeEach(() => {
  server = new Server();
});

function computer(
  name: string,
  o: { slot?: MemorySlot; lapsed?: { v: boolean }; user?: string; feature?: FeatureState; folders?: string[] } = {},
) {
  const account = {
    userId: (o.user ?? "u1") as string | null,
    lapsed: false,
    features: { sync: o.feature ?? ("available" as FeatureState), llm: "locked" as FeatureState },
    call: <T>(run: (t: string) => Promise<T>) => run(name),
  };
  const slot = o.slot ?? new MemorySlot();
  const logs: string[] = [];
  const views: KeysView[] = [];
  /** Each time sync ended here: had the server lost everything? */
  const left: boolean[] = [];
  let asked: string | undefined;
  const lapsed = o.lapsed ?? { v: false };
  const s = new SyncService({
    account,
    client: server.client,
    origin: "https://x",
    slot,
    computerName: name,
    leaving: (wiped) => {
      if (!s.keys) throw new Error("the keys are gone already");
      left.push(wiped);
    },
    folders: () => o.folders ?? ["/data"],
    asked: { read: () => asked, write: (v) => (asked = v) },
    lapsed: { read: () => lapsed.v, write: (v) => (lapsed.v = v) },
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
      ended?: string;
    } | null;
  return { s, account, slot, lapsed, saved, logs, views, left };
}
const codeOf = (r: SyncStep) => {
  if (r.step !== "new-code") throw new Error(`expected a new code, got ${JSON.stringify(r)}`);
  return r.code;
};
/** Set up with the code of another one. */
async function next(code: string, name = "two") {
  const c = computer(name);
  expect(await c.s.enter(code)).toEqual({ step: "done" });
  return c;
}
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
    expect(a.s.view).toEqual({ state: "on", ended: null, stopped: null, data: true, computers: 1, ask: false });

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
    expect(server.keys!.code).toBeTruthy();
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
    expect(await a.s.confirm()).toMatchObject({ step: "failed", error: expect.stringMatching(/try again/i) });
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
    expect(a.s.view).toMatchObject({ state: "off", ended: "deleted", data: false });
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
    expect(a.s.view).toMatchObject({ state: "off", ended: "restarted", ask: false });
    expect(a.left).toEqual([true]);
    const { deviceId } = a.saved()!;
    // Also after the app was started again.
    const again = computer("one", { slot: a.slot });
    expect(again.s.view.ended).toBe("restarted");
    expect(await again.s.enter(code)).toEqual({ step: "done" });
    expect(again.s.view).toMatchObject({ state: "on", ended: null });
    expect(again.saved()!.deviceId).toBe(deviceId);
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
    expect(a.s.view).toEqual({ state: "off", ended: null, stopped: null, data: false, computers: null, ask: false });
    await a.s.check();
    expect(server.calls).toEqual([]);
    a.account.userId = "u2";
    a.s.accountChanged();
    expect(a.s.view.state).toBe("off");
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
    expect(a.s.view.state).toBe("on");
    expect(server.devices).toHaveLength(2);
    expect(a.saved()!.deviceId).not.toBe(copy.saved()!.deviceId);
  });
});

describe("a new recovery code", () => {
  it("the old one opens nothing any more; every computer goes on with the same keys and shows the new one", async () => {
    const a = await first();
    const b = await next(a.code);
    const before = a.saved()!;
    const r = await a.s.changeCode();
    expect(r).toMatchObject({ step: "new-code", replaces: true, cloudFolder: null });
    const code = codeOf(r);
    // Nothing has changed before it is confirmed.
    expect(await computer("x").s.enter(a.code)).toEqual({ step: "done" });
    a.s.cancel();
    expect(a.s.code()).toBe(a.code);

    const second = codeOf(await a.s.changeCode());
    expect(second).not.toBe(code);
    expect(await a.s.confirm()).toEqual({ step: "done" });
    expect(a.saved()).toEqual({ ...before, code: second });
    expect(b.s.code()).toBe(a.code);
    await b.s.check();
    expect(b.s.code()).toBe(second);
    expect(b.saved()!.accountKey).toBe(before.accountKey);

    const c = computer("three");
    expect(await c.s.enter(a.code)).toMatchObject({ step: "enter-code", error: expect.stringMatching(/may have been changed/) });
    expect(await c.s.enter(second)).toEqual({ step: "done" });
    expect(JSON.stringify([server.keys, a.logs, b.logs])).not.toContain(second);
  });

  it("the answer is lost: trying again finishes; closed instead, the next check finds the code that counts", async () => {
    const a = await first();
    for (const again of [true, false]) {
      const code = codeOf(await a.s.changeCode());
      server.fault = (call, done) => call === "code" && done && offline();
      expect((await a.s.confirm()).step).toBe("failed");
      server.fault = null;
      if (again) expect(await a.s.confirm()).toEqual({ step: "done" });
      else {
        a.s.cancel();
        await a.s.check();
      }
      expect(a.s.code()).toBe(code);
      expect((await computer("new").s.enter(code)).step).toBe("done");
    }
  });

  it("changed on two computers at once: the second one is shown the code that counts", async () => {
    const a = await first();
    const b = await next(a.code);
    const code = codeOf(await a.s.changeCode());
    await b.s.changeCode();
    await a.s.confirm();
    expect(await b.s.confirm()).toMatchObject({ step: "show", code, error: expect.stringMatching(/another computer/) });
    expect(b.s.code()).toBe(code);
  });

  it("started over meanwhile: the old account key does not replace the new one", async () => {
    const a = await first();
    const b = await next(a.code);
    await a.s.changeCode();
    const code = codeOf(await b.s.startOver());
    await b.s.confirm();
    expect((await a.s.confirm()).step).toBe("failed");
    expect(a.s.view.ended).toBe("restarted");
    expect((await computer("three").s.enter(code)).step).toBe("done");
    expect((await a.s.changeCode()).step).toBe("failed");
  });
});

describe("the list of computers", () => {
  it("names are readable here only; this one first", async () => {
    const a = await first("An's laptop");
    await next(a.code, "Office");
    const { computers, error } = await a.s.computers();
    expect(error).toBeNull();
    expect(computers.map((c) => [c.name, c.current])).toEqual([
      ["An's laptop", true],
      ["Office", false],
    ]);
    server.devices[1]!.name = "AAAA";
    expect((await a.s.computers()).computers[1]!.name).toBeNull();
    server.fault = offline;
    expect(await a.s.computers()).toEqual({ computers: [], error: expect.stringMatching(/server/) });
    expect(a.s.view.state).toBe("on");
  });

  it("removed: sync ends there, the keys go, and signing in again does not bring it back without the code", async () => {
    const a = await first();
    const b = await next(a.code);
    const { deviceId } = b.saved()!;
    expect(b.s.hasDevice(a.saved()!.deviceId)).toBe(true);
    expect(await a.s.remove(deviceId)).toBeNull();
    expect(a.s.hasDevice(deviceId)).toBe(false);
    expect(a.s.view.computers).toBe(1);

    b.account.userId = null;
    b.s.accountChanged();
    b.account.userId = "u1";
    b.s.accountChanged();
    await b.s.check();
    expect(b.s.view).toMatchObject({ state: "off", ended: "removed", ask: false });
    expect(b.slot.get()).not.toContain(a.saved()!.accountKey);
    expect(b.s.keys).toBeNull();
    expect(server.devices).toHaveLength(1);
    expect(await b.s.start()).toEqual({ step: "enter-code" });
    expect(await b.s.enter(a.code)).toEqual({ step: "done" });
    expect(b.saved()!.deviceId).toBe(deviceId);
  });

  it("this computer is not removed but turned off", async () => {
    const a = await first();
    expect(await a.s.remove(a.saved()!.deviceId)).not.toBeNull();
    expect(server.devices).toHaveLength(1);
  });

  it("a new name of the computer reaches the list", async () => {
    const a = await first("old name");
    const renamed = computer("new name", { slot: a.slot });
    await renamed.s.check();
    expect((await renamed.s.computers()).computers.map((c) => c.name)).toEqual(["new name"]);
  });
});

describe("turning it off here", () => {
  it("at once; out of the list; on again without the code, as the same computer", async () => {
    const a = await first();
    await next(a.code);
    const before = a.saved()!;
    await a.s.turnOff();
    expect(a.s.view).toMatchObject({ state: "off", ended: "off", data: true, computers: 1, ask: false });
    expect(a.s.keys).toBeNull();
    expect(a.left).toEqual([false]);
    expect(server.devices.map((d) => d.token)).toEqual(["two"]);
    server.calls = [];
    await a.s.check();
    expect(server.calls).toEqual([]);

    expect(await a.s.start()).toEqual({ step: "done" });
    expect(a.saved()).toEqual(before);
    expect(server.devices).toHaveLength(2);
  });

  it("offline: off all the same; the list is told later", async () => {
    const a = await first();
    server.fault = offline;
    await a.s.turnOff();
    expect(a.s.view.state).toBe("off");
    expect(server.devices).toHaveLength(1);
    server.fault = null;
    await a.s.check();
    expect(server.devices).toEqual([]);
    expect(a.s.view.ended).toBe("off");
  });

  it("while a check is on its way: it does not come back on", async () => {
    const a = await first();
    // Signed in again: the check ties the computer to the new session.
    server.devices[0]!.token = "old session";
    let off: Promise<void> | null = null;
    server.fault = (call, done) => {
      if (call === "device" && done) off ??= a.s.turnOff();
    };
    await a.s.check();
    await off;
    expect(a.s.view.ended).toBe("off");
    expect(server.devices).toEqual([]);
  });

  it("the code was changed, or everything started over, while it was off", async () => {
    const a = await first();
    const b = await next(a.code);
    await a.s.turnOff();
    const code = codeOf(await b.s.changeCode());
    await b.s.confirm();
    expect(await a.s.start()).toEqual({ step: "done" });
    expect(a.s.code()).toBe(code);

    await a.s.turnOff();
    const last = codeOf(await b.s.startOver());
    await b.s.confirm();
    expect(await a.s.start()).toEqual({ step: "enter-code" });
    expect(await a.s.enter(last)).toEqual({ step: "done" });
  });
});

describe("deleting the synced data", () => {
  it("off on every computer; a computer that never synced can do it too, without Pro", async () => {
    const a = await first();
    const b = computer("two", { feature: "expired" });
    b.s.accountChanged();
    await b.s.check();
    expect(b.s.view).toMatchObject({ state: "off", data: true });
    expect(await b.s.deleteAll()).toBeNull();
    expect([server.keys, server.devices]).toEqual([null, []]);
    expect(b.s.view).toMatchObject({ data: false, ended: null });
    await a.s.check();
    expect(a.s.view).toMatchObject({ state: "off", ended: "deleted", data: false });
    expect(a.left).toEqual([true]);
    // From nothing: a new code.
    expect(codeOf(await a.s.start())).not.toBe(a.code);
  });

  it("here, and when the answer is lost: trying again is fine", async () => {
    const a = await first();
    server.fault = (call, done) => call === "wipe" && done && offline();
    expect(await a.s.deleteAll()).toMatch(/try again/i);
    server.fault = null;
    expect(await a.s.deleteAll()).toBeNull();
    expect(a.s.view).toMatchObject({ state: "off", ended: "deleted" });
    expect(a.saved()!.accountKey).toBeUndefined();
  });

  it("offline: nothing changes", async () => {
    const a = await first();
    server.fault = offline;
    expect(await a.s.deleteAll()).toMatch(/server/);
    expect(a.s.view.state).toBe("on");
  });

  it("without the feature ever, the server is not asked", async () => {
    const a = computer("one", { feature: "locked" });
    a.s.accountChanged();
    await a.s.check();
    expect(server.calls).toEqual([]);
  });
});

describe("the notice that sync has stopped", () => {
  it("for what happened on another computer; closed, it stays closed, also after a restart", async () => {
    const a = await first();
    const b = await next(a.code);
    expect(b.s.view.stopped).toBeNull();
    await a.s.remove(b.saved()!.deviceId);
    await b.s.check();
    expect(b.s.view.stopped).toBe("removed");
    b.s.dismiss();
    expect(b.s.view).toMatchObject({ ended: "removed", stopped: null });
    expect(computer("two", { slot: b.slot }).s.view.stopped).toBeNull();
    // On again, then something else happens: that is said.
    expect(await b.s.enter(a.code)).toEqual({ step: "done" });
    expect(await a.s.deleteAll()).toBeNull();
    await b.s.check();
    expect(b.s.view.stopped).toBe("deleted");
  });

  it("not for what the user did here", async () => {
    const a = await first();
    await a.s.turnOff();
    expect(a.s.view).toMatchObject({ ended: "off", stopped: null });
    await a.s.start();
    expect(await a.s.deleteAll()).toBeNull();
    expect(a.s.view).toMatchObject({ ended: "deleted", stopped: null });
  });

  it("access ended: closed, it comes back only when access was renewed and ends again", async () => {
    const a = await first();
    a.account.features.sync = "expired";
    a.s.accountChanged();
    expect(a.s.view).toMatchObject({ state: "on", stopped: "expired" });
    a.s.dismiss();
    a.s.accountChanged();
    expect(a.s.view).toMatchObject({ state: "on", stopped: null });
    a.account.features.sync = "available";
    a.s.accountChanged();
    a.account.features.sync = "expired";
    a.s.accountChanged();
    expect(a.s.view.stopped).toBe("expired");
  });

  it("the session ended: said until signing in or closing it, also after a restart; not after signing out", async () => {
    const a = await first();
    a.s.accountChanged();
    const signOut = (lapsed: boolean) => {
      Object.assign(a.account, { userId: null, lapsed });
      a.s.accountChanged();
    };
    const signIn = () => {
      Object.assign(a.account, { userId: "u1", lapsed: false });
      a.s.accountChanged();
    };
    signOut(false);
    expect(a.s.view.stopped).toBeNull();
    signIn();
    signOut(true);
    expect(a.s.view).toMatchObject({ state: "off", stopped: "signed-out" });
    const later = computer("one", { slot: a.slot, lapsed: a.lapsed });
    later.account.userId = null;
    expect(later.s.view.stopped).toBe("signed-out");
    signIn();
    expect(a.s.view).toMatchObject({ state: "on", stopped: null });
    signOut(true);
    a.s.dismiss();
    expect([a.s.view.stopped, a.lapsed.v]).toEqual([null, false]);
    // Sync was off anyway: nothing has stopped.
    signIn();
    await a.s.turnOff();
    signOut(true);
    expect(a.s.view.stopped).toBeNull();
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
