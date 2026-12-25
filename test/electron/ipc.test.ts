/**
 * The IPC contract (src/electron/ipc/): one table for main, the preload and the renderers.
 * Types are checked by the compiler (contract ↔ argument schemas ↔ handlers ↔ renderer views);
 * this covers what the compiler cannot see: run-time validation, and that no call bypasses the contract.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseArgs, IPC_ARGS } from "../../src/electron/ipc/args.js";
import { CONTRACT_CHANNEL, contractTable, IPC_CHANNELS, IPC_EVENTS, REC_CHANNEL, type IpcMethod } from "../../src/electron/ipc/contract.js";

const root = path.resolve(import.meta.dirname, "../..");
const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8");
const methods = Object.keys(IPC_CHANNELS) as IpcMethod[];

describe("contract table", () => {
  it("has one channel per call, all distinct, and an argument schema for each", () => {
    expect(new Set(Object.values(IPC_CHANNELS)).size).toBe(methods.length);
    expect(Object.keys(IPC_ARGS).sort()).toEqual([...methods].sort());
    const t = contractTable();
    expect(t.methods).toEqual(IPC_CHANNELS);
    expect(t.events).toEqual(IPC_EVENTS);
    expect(t.rec).toBe(REC_CHANNEL);
  });
});

describe("parseArgs", () => {
  it("passes well-formed arguments through", () => {
    expect(parseArgs("setTodo", ["2026-12-07-1000", 3, true, "a"])).toEqual(["2026-12-07-1000", 3, true, "a"]);
    expect(parseArgs("setFolder", ["m", null])).toEqual(["m", null]);
    expect(parseArgs("setKey", ["openai", null])).toEqual(["openai", null]);
    expect(parseArgs("getState", [])).toEqual([]);
    expect(parseArgs("start", [{ title: "", folder: null }])).toEqual([{ title: "", folder: null }]);
  });

  it("refuses wrong types, values outside an enum, missing and extra arguments, naming the call", () => {
    expect(() => parseArgs("setTodo", ["m", "3", true, "a"])).toThrow(/bad arguments for setTodo: 1:/);
    expect(() => parseArgs("setTodo", ["m", -1, true, "a"])).toThrow(/setTodo: 1:/);
    expect(() => parseArgs("setProvider", ["gemini"])).toThrow(/setProvider: 0:/);
    expect(() => parseArgs("openPrivacy", ["camera"])).toThrow(/openPrivacy/);
    expect(() => parseArgs("rename", ["m"])).toThrow(/rename/);
    expect(() => parseArgs("getState", ["x"])).toThrow(/getState/);
    expect(() => parseArgs("getMeeting", [""])).toThrow(/getMeeting: 0:/);
    expect(() => parseArgs("start", [{ title: "x" }])).toThrow(/start: 0\.folder:/);
  });
});

describe("no call bypasses the contract", () => {
  const srcFiles = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name);
      return e.isDirectory() ? srcFiles(p) : /\.(c?ts)$/.test(e.name) ? [p] : [];
    });

  it("ipcMain.handle is called only by the contract's registration helper", () => {
    const users = srcFiles(path.join(root, "src"))
      .filter((f) => /ipcMain\.handle\(/.test(fs.readFileSync(f, "utf8")))
      .map((f) => path.relative(root, f));
    expect(users).toEqual([path.join("src", "electron", "ipc", "main.ts")]);
  });

  it("main registers a handler for every call, and only for calls of the contract", () => {
    const main = read("src/electron/main/ipc-handlers.ts");
    const registered = [...main.matchAll(/\bhandle(?:Ipc)?\("(\w+)"/g)].map((m) => m[1]!);
    expect([...registered].sort()).toEqual([...methods].sort());
  });

  it("the preload names no call channel itself: it builds the bridge from the table main sends", () => {
    const preload = read("src/electron/preload.cts");
    expect(preload).toContain(`sendSync("${CONTRACT_CHANNEL}")`);
    expect(preload).not.toMatch(/ipcRenderer\.invoke\("/);
    for (const c of Object.values(IPC_CHANNELS)) expect(preload).not.toContain(`"${c}"`);
  });
});
