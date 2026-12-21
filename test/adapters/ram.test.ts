import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { acquireModelRam, availableBytes, parseVmStat, ramNeed } from "../../src/adapters/models/ram.js";
import { RamError } from "../../src/core/errors.js";
import { findModel } from "../../src/adapters/models/registry.js";
import { defaultConfig } from "../../src/core/config.js";

const VM = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                     4049.
Pages active:                                 265684.
Pages inactive:                               264652.
Pages speculative:                                95.
Pages wired down:                             143769.
Pages purgeable:                                 986.
"Translation faults":                     8329095689.
Pages stored in compressor:                  1818235.
`;
const GB = 1024 ** 3;

describe("RAM estimate", () => {
  it("parses vm_stat and counts free + inactive + speculative + purgeable", () => {
    const vm = parseVmStat(VM);
    expect(vm.pageSize).toBe(16384);
    expect(vm.pages["Translation faults"]).toBe(8329095689);
    expect(availableBytes(vm)).toBe((4049 + 264652 + 95 + 986) * 16384);
  });
  it("model needs: whisper large-v3 ≈ 3.9 GB", () => {
    expect(ramNeed(findModel("large-v3")!) / 1e9).toBeCloseTo(3.87, 1);
  });
  // The local model as configured: a KV cache for 8 of 32 layers only. Reading contextSize from the
  // defaults makes this fail if someone widens the window past what 16 GB can give.
  it("model needs: the configured local model fits on 16 GB", () => {
    const cfg = defaultConfig();
    const entry = findModel(cfg.llm.local.model)!;
    const need = ramNeed(entry, { contextSize: cfg.llm.local.contextSize }) / 1e9;
    // 16 GB machine: the gate also keeps ram.reserveMb free, and macOS needs its own room.
    expect(need + cfg.ram.reserveMb / 1024).toBeLessThan(9);
    expect(entry.kvBytesPerToken).toBe(2 * 8 * 4 * 256 * 2);
  });
});

describe("acquireModelRam", () => {
  const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "ram-"));

  it("refuses when memory is short, with the numbers", () => {
    const runDir = dir();
    expect(() => acquireModelRam("whisper", 4 * GB, { runDir, reserveBytes: 0.5 * GB, available: () => 3 * GB })).toThrow(
      /Not enough RAM to load whisper: it needs about 4\.0 GB.*about 3\.0 GB of/,
    );
    expect(fs.existsSync(path.join(runDir, "model.lock"))).toBe(false);
  });

  it("one model at a time: a second load is refused until the first is released", () => {
    const o = { runDir: dir(), reserveBytes: 0, available: () => 100 * GB };
    const a = acquireModelRam("ggml-large-v3.bin", GB, o);
    expect(() => acquireModelRam("Qwen3-8B.gguf", GB, o)).toThrow(RamError);
    expect(() => acquireModelRam("Qwen3-8B.gguf", GB, o)).toThrow(/ggml-large-v3.bin is in RAM/);
    a.release();
    acquireModelRam("Qwen3-8B.gguf", GB, o).release();
  });

  it("a lock left by a dead process is taken over", () => {
    const o = { runDir: dir(), reserveBytes: 0, available: () => 100 * GB };
    fs.writeFileSync(
      path.join(o.runDir, "model.lock"),
      JSON.stringify({ pid: 999999, model: "x", bytes: 1, since: new Date().toISOString() }),
    );
    acquireModelRam("y", GB, o).release();
  });
});
