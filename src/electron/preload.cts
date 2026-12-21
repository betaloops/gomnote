/**
 * Preload (sandboxed, CommonJS). The only bridge between renderers and main.
 * Main checks which window each call comes from (capture vs app UI) and validates every argument.
 *
 * Generic on purpose: the calls, their channels and the events are the IPC contract
 * (src/electron/ipc/contract.ts). A sandboxed preload cannot import it, so main hands the table over
 * synchronously at window start, as it does the UI dictionary. Nothing here changes when a call is added.
 */
import { contextBridge, ipcRenderer } from "electron";
import type { ContractTable } from "./ipc/contract.js";

// UI language (src/core/i18n/): synchronous so the first render is already in it.
contextBridge.exposeInMainWorld("i18n", ipcRenderer.sendSync("i18n:get"));

const table = ipcRenderer.sendSync("ipc:contract") as ContractTable;
const events = new Set<string>(table.events);

const bridge: Record<string, unknown> = {
  // capture window → RecordingSession
  send: (msg: unknown, pcm?: Float32Array) => ipcRenderer.send(table.rec, msg, pcm),
  on: (event: string, cb: (payload: unknown) => void) => {
    if (events.has(event)) ipcRenderer.on(event, (_e, p) => cb(p));
  },
};
for (const [method, channel] of Object.entries(table.methods)) {
  bridge[method] = (...args: unknown[]) => ipcRenderer.invoke(channel, ...args);
}

contextBridge.exposeInMainWorld("bridge", bridge);
