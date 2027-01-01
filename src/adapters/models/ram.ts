/**
 * RAM gate for model loading (CLAUDE.md, additional architecture decision #6).
 *
 * 16 GB is shared by whisper (~3.9 GB), a local LLM (~7.7 GB with its KV cache), the call app
 * and the browser. The rules:
 *   1. One model at a time, machine-wide. Whisper and a local LLM are never resident together.
 *      A lock file (O_EXCL) records which process holds a model; a second load is refused,
 *      whether it comes from this process or another one (near-live worker vs the queue).
 *   2. Before loading, an explicit check: estimated need vs memory the system can give now.
 *      Not enough → refuse with a clear error. Never "load and see"; models do not negotiate
 *      or shrink each other.
 * Pure parts (parseVmStat, availableBytes, ramNeed) are unit-tested.
 * Measured on M1 16 GB: whisper-server large-v3 footprint 3.47 GB idle (estimate 3.6 GiB).
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Config } from "../../core/config.js";
import { findModel, type ModelEntry } from "./registry.js";
import { lang, t } from "../../core/i18n/index.js";
import { RamError } from "../../core/errors.js";

export function parseVmStat(text: string): { pageSize: number; pages: Record<string, number> } {
  const pageSize = Number(/page size of (\d+) bytes/.exec(text)?.[1] ?? 16384);
  const pages: Record<string, number> = {};
  for (const m of text.matchAll(/^"?([^":]+)"?:\s+(\d+)\.?$/gm)) pages[m[1]!.trim()] = Number(m[2]);
  return { pageSize, pages };
}

/**
 * Memory the system can hand to a new process without pushing active pages out:
 * free + inactive + speculative + purgeable. Compressed and wired memory are not counted.
 */
export function availableBytes(vm: ReturnType<typeof parseVmStat>): number {
  const p = (k: string) => vm.pages[k] ?? 0;
  return (p("Pages free") + p("Pages inactive") + p("Pages speculative") + p("Pages purgeable")) * vm.pageSize;
}

/**
 * Memory available now, as macOS itself judges it: kern.memorystatus_level is the kernel's
 * "System-wide memory free percentage" (memory_pressure), which counts what it can reclaim
 * or compress without pressure. The vm_stat estimate is stricter (measured on M1 16 GB: it said
 * 3.7 GB while whisper large-v3 still loaded in 4 s) and is only the fallback.
 *
 * Windows: os.freemem() is GlobalMemoryStatusEx's ullAvailPhys, the "Available" of Task Manager
 * (free + standby list, which Windows hands out without paging anything). Not measured against a
 * real model load yet.
 */
function systemAvailableBytes(): number {
  if (process.platform === "win32") return os.freemem();
  try {
    const pct = Number(execFileSync("/usr/sbin/sysctl", ["-n", "kern.memorystatus_level"], { encoding: "utf8" }).trim());
    if (pct > 0 && pct <= 100) return Math.round((pct / 100) * os.totalmem());
  } catch {
    /* fall back to vm_stat */
  }
  return availableBytes(parseVmStat(execFileSync("/usr/bin/vm_stat", { encoding: "utf8" })));
}

const MB = 1024 * 1024;
const fmtGb = (b: number) => `${(b / 1024 ** 3).toFixed(1).replace(".", lang() === "vi" ? "," : ".")} GB`;

/**
 * Estimated resident size of a loaded model.
 * - whisper: weights + encoder/decoder buffers ≈ 1.25 × file (large-v3: 3.1 GB → 3.9 GB).
 * - llm: weights + KV cache for the whole context + compute buffers.
 * - vad, speaker (CAM++ 28 MB): negligible next to the model they serve.
 */
export function ramNeed(entry: Pick<ModelEntry, "kind" | "bytes" | "kvBytesPerToken">, o: { contextSize?: number } = {}): number {
  switch (entry.kind) {
    case "whisper":
      return Math.round(entry.bytes * 1.25);
    case "llm":
      return entry.bytes + (entry.kvBytesPerToken ?? 0) * (o.contextSize ?? 0) + 512 * MB;
    default:
      return 0;
  }
}

export interface ModelLease {
  release(): void;
  /** The server that holds the model: found again (`reapModelServer`) if this process dies without stopping it. */
  server(pid: number | undefined, bin: string): void;
}

interface LockInfo {
  pid: number;
  model: string;
  bytes: number;
  since: string;
  server?: { pid: number; bin: string };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

const lockFile = (runDir: string) => path.join(runDir, "model.lock");

function readLock(runDir: string): LockInfo | null {
  try {
    return JSON.parse(fs.readFileSync(lockFile(runDir), "utf8")) as LockInfo;
  } catch {
    return null; // none, being written, or garbage
  }
}

/** File name of the model loaded right now by a live process (the lock holder), or null. */
export function heldModel(runDir: string): string | null {
  const held = readLock(runDir);
  return held && alive(held.pid) ? held.model : null;
}

/** Whether `pid` still runs `bin`: the system gives the number of a process that ended to another one. */
function runs(pid: number, bin: string): boolean {
  try {
    const out =
      process.platform === "win32"
        ? execFileSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true })
        : execFileSync("/bin/ps", ["-o", "comm=", "-p", String(pid)], { encoding: "utf8" });
    return out.includes(path.basename(bin));
  } catch {
    return false; // ps: no such process
  }
}

function killServer(held: LockInfo): boolean {
  const s = held.server;
  if (!s || !runs(s.pid, s.bin)) return false;
  try {
    process.kill(s.pid, "SIGKILL"); // it only reads the model: nothing to save
    return true;
  } catch {
    return false;
  }
}

/**
 * Ends the model server left by a process that is gone, or by one of `owners` (they are going), and frees the slot.
 * A CLI child dies with the app at once, without a chance to stop its whisper-server / llama-server, which would keep
 * gigabytes of RAM. Returns the model that was unloaded. The lock of any other live process is left alone.
 */
export function reapModelServer(runDir: string, owners: number[] = []): string | null {
  const held = readLock(runDir);
  if (!held || (alive(held.pid) && !owners.includes(held.pid))) return null;
  const killed = killServer(held);
  fs.rmSync(lockFile(runDir), { force: true });
  return killed ? held.model : null;
}

export interface RamGateOptions {
  /** Folder of the machine-wide lock (app support/run). */
  runDir: string;
  /** Kept free on top of the model's need (call app, browser, the OS). */
  reserveBytes: number;
  /** Injectable for tests. */
  available?: () => number;
}

/**
 * Check, then take the single model slot. Throws RamError (in Vietnamese, shown to the user)
 * when another model is loaded or memory is short. Call release() after the model process exits.
 */
export function acquireModelRam(model: string, needBytes: number, o: RamGateOptions): ModelLease {
  fs.mkdirSync(o.runDir, { recursive: true });
  const lock = lockFile(o.runDir);
  for (let attempt = 0; ; attempt++) {
    let fd: number;
    try {
      fd = fs.openSync(lock, "wx");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST" || attempt > 2) throw e;
      const held = readLock(o.runDir);
      if (held && alive(held.pid)) {
        throw new RamError(
          t(
            "Not loading {model}: {held} is in RAM (pid {pid}, since {since}). Whisper and the local LLM run one after the other, never together; wait for the other job to finish, then try again.",
            { model, held: held.model, pid: held.pid, since: held.since.slice(11, 19) },
          ),
        );
      }
      // The holder died without releasing. Its server must be gone before free RAM is measured below.
      if (held?.server && killServer(held))
        for (let i = 0; i < 60 && alive(held.server.pid); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      fs.rmSync(lock, { force: true });
      continue;
    }
    try {
      const avail = (o.available ?? systemAvailableBytes)();
      if (needBytes + o.reserveBytes > avail) {
        throw new RamError(
          t(
            "Not enough RAM to load {model}: it needs about {need} (+{reserve} reserve) and about {free} of {total} is free. Close some heavy apps (a browser with many tabs, …) and try again.",
            { model, need: fmtGb(needBytes), reserve: fmtGb(o.reserveBytes), free: fmtGb(avail), total: fmtGb(os.totalmem()) },
          ),
        );
      }
      const info: LockInfo = { pid: process.pid, model, bytes: needBytes, since: new Date().toISOString() };
      fs.writeSync(fd, JSON.stringify(info));
    } catch (e) {
      fs.closeSync(fd);
      fs.rmSync(lock, { force: true });
      throw e;
    }
    fs.closeSync(fd);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      try {
        const cur = JSON.parse(fs.readFileSync(lock, "utf8")) as LockInfo;
        if (cur.pid === process.pid && cur.model === model) fs.rmSync(lock, { force: true });
      } catch {
        /* already gone */
      }
      process.off("exit", release);
    };
    process.on("exit", release);
    const server = (pid: number | undefined, bin: string) => {
      const cur = readLock(o.runDir);
      if (released || pid === undefined || cur?.pid !== process.pid) return;
      const tmp = `${lock}.${process.pid}`; // renamed into place: a reader never sees half a file
      fs.writeFileSync(tmp, JSON.stringify({ ...cur, server: { pid, bin } } satisfies LockInfo));
      fs.renameSync(tmp, lock);
    };
    return { release, server };
  }
}

/**
 * The gate for a configured model: a function the engine calls right before spawning it.
 * A model given as a path (not in the registry) is estimated from its file size as whisper/llm.
 */
export function modelGate(cfg: Config, kind: "whisper" | "llm", ref: string, modelPath: string): () => ModelLease {
  return () => {
    const entry = findModel(ref) ?? { kind, bytes: fs.existsSync(modelPath) ? fs.statSync(modelPath).size : 0 };
    const need = ramNeed(entry, { contextSize: kind === "llm" ? cfg.llm.local.contextSize : undefined });
    return acquireModelRam(path.basename(modelPath), need, { runDir: cfg.paths.runDir, reserveBytes: cfg.ram.reserveMb * MB });
  };
}
