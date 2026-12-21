/**
 * Main side of the IPC contract (contract.ts): handler registration, typed by IpcMethods, with every
 * argument validated at run time (args.ts) before the handler sees it. A renderer is less trusted than
 * main: it renders text from files and LLMs.
 */
import { ipcMain, type IpcMainInvokeEvent } from "electron";
import type { AsrEngineId } from "../../core/asr.js";
import { parseArgs } from "./args.js";
import { CONTRACT_CHANNEL, contractTable, IPC_CHANNELS, type IpcMethod, type IpcMethods } from "./contract.js";
import type { AsrEngineId as ViewAsrEngineId } from "./views.js";

export type Handler<K extends IpcMethod> = (...args: IpcMethods[K]["args"]) => IpcMethods[K]["ret"] | Promise<IpcMethods[K]["ret"]>;

/**
 * Register the handler of `method`. `allow` says which window may call it (the app window, the
 * meeting-detection popup…); others get "forbidden".
 */
export function handleIpc<K extends IpcMethod>(method: K, allow: (e: IpcMainInvokeEvent) => boolean, fn: Handler<K>): void {
  ipcMain.handle(IPC_CHANNELS[method], (e, ...raw: unknown[]) => {
    if (!allow(e)) throw new Error("forbidden");
    return fn(...parseArgs(method, raw));
  });
}

/** Answer the preload's synchronous request for the table. */
export function installContractChannel(): void {
  ipcMain.on(CONTRACT_CHANNEL, (e) => {
    e.returnValue = contractTable();
  });
}

// Compile-time: views.ts (renderer side, no imports) repeats some unions of the core; they must stay equal.
type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const _sameEngines: Same<ViewAsrEngineId, AsrEngineId> = true;
void _sameEngines;
