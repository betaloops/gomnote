/** What the app window shows a meeting as (renderer/app/status.ts). */
import { describe, expect, it } from "vitest";
import { statusIn } from "../../src/electron/renderer/app/status.js";

const idle = { recording: null, processing: null, queue: [] };

describe("statusIn", () => {
  it("recording: only the meeting main records, whatever was read from disk", () => {
    expect(statusIn({ id: "a", status: "stopped" }, { ...idle, recording: { id: "a" } })).toBe("recording");
    expect(statusIn({ id: "a", status: "recording" }, idle)).toBe("stopped"); // read just before it stopped
    expect(statusIn({ id: "a", status: "recording" }, { ...idle, recording: { id: "b" } })).toBe("stopped");
  });

  it("otherwise the queue, then what is on disk", () => {
    const now = { ...idle, processing: { id: "a" }, queue: ["b"] };
    expect(statusIn({ id: "a", status: "stopped" }, now)).toBe("processing");
    expect(statusIn({ id: "b", status: "stopped" }, now)).toBe("queued");
    expect(statusIn({ id: "c", status: "failed" }, now)).toBe("failed");
    expect(statusIn({ id: "c", status: "done" }, null)).toBe("done");
  });
});
