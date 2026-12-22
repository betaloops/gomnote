import { describe, expect, it } from "vitest";
import { defaultConfig } from "../../src/core/config.js";
import { callAppOf, MeetingDetector, parseMicLine, type MicApp } from "../../src/domain/meeting-detect/detector.js";
import { nextPrompt, promptView } from "../../src/domain/meeting-detect/prompt.js";

const apps = defaultConfig().meetingDetect.apps;
const teams: MicApp = { pid: 10, bundle: "com.microsoft.teams2.helper" };
const zoom: MicApp = { pid: 20, bundle: "us.zoom.xos" };
const other: MicApp = { pid: 30, bundle: "com.superduper.dictation" };
const S = 1000;

function detector() {
  return new MeetingDetector({ apps, minMs: 15 * S, endGraceMs: 10 * S });
}

describe("parseMicLine", () => {
  it("reads mic-watch lines", () => {
    expect(parseMicLine('{"apps":[{"bundle":"us.zoom.xos","pid":5},{"pid":6}],"t":"mic"}')).toEqual({
      t: "mic",
      apps: [
        { pid: 5, bundle: "us.zoom.xos" },
        { pid: 6, bundle: "" },
      ],
    });
    expect(parseMicLine('{"t":"error","msg":"x"}')).toEqual({ t: "error", msg: "x" });
    expect(parseMicLine("not json")).toBeNull();
    expect(parseMicLine('{"t":"mic"}')).toBeNull();
  });

  it("reads the Windows helper's lines (extra exe field, backslashes in the path)", () => {
    const line =
      '{"apps":[{"bundle":"MSTeams_8wekyb3d8bbwe","exe":"C:\\\\Program Files\\\\WindowsApps\\\\MSTeams\\\\ms-teams.exe","pid":4120}],"t":"mic"}';
    expect(parseMicLine(line)).toEqual({ t: "mic", apps: [{ pid: 4120, bundle: "MSTeams_8wekyb3d8bbwe" }] });
  });
});

describe("callAppOf", () => {
  it("matches Teams (new, helper) and Zoom by bundle prefix, nothing else", () => {
    expect(callAppOf(apps, "com.microsoft.teams2")?.name).toBe("Microsoft Teams");
    expect(callAppOf(apps, "com.microsoft.teams2.helper")?.name).toBe("Microsoft Teams");
    expect(callAppOf(apps, "us.zoom.xos")?.name).toBe("Zoom");
    expect(callAppOf(apps, "com.microsoft.edgemac")).toBeNull();
    expect(callAppOf(apps, "")).toBeNull();
  });
});

describe("MeetingDetector", () => {
  it("starts only after the call app held the mic for minMs", () => {
    const d = detector();
    expect(d.update([teams, other], 0)).toEqual([]);
    expect(d.tick(14 * S)).toEqual([]);
    expect(d.holding()).toEqual([{ app: "Microsoft Teams", since: 0, confirmed: false }]);
    expect(d.tick(15 * S)).toEqual([{ type: "start", app: "Microsoft Teams", since: 0, at: 15 * S }]);
    expect(d.tick(16 * S)).toEqual([]); // once
    expect(d.active()).toEqual([{ app: "Microsoft Teams", since: 0 }]);
  });

  it("ignores apps that are not call apps", () => {
    const d = detector();
    d.update([other], 0);
    expect(d.tick(60 * S)).toEqual([]);
    expect(d.holding()).toEqual([]);
  });

  it("a short mic check never starts a meeting", () => {
    const d = detector();
    d.update([zoom], 0);
    d.update([], 5 * S);
    expect(d.tick(30 * S)).toEqual([]);
    expect(d.active()).toEqual([]);
  });

  it("ends after the mic is released for endGraceMs; shorter gaps keep the meeting", () => {
    const d = detector();
    d.update([teams], 0);
    d.tick(15 * S);
    d.update([], 100 * S); // device switch
    expect(d.tick(105 * S)).toEqual([]);
    d.update([teams], 106 * S);
    expect(d.tick(200 * S)).toEqual([]);
    expect(d.active()).toEqual([{ app: "Microsoft Teams", since: 0 }]);
    d.update([], 300 * S);
    expect(d.tick(309 * S)).toEqual([]);
    expect(d.tick(310 * S)).toEqual([{ type: "end", app: "Microsoft Teams", since: 0, at: 300 * S }]);
    expect(d.active()).toEqual([]);
  });

  it("a new hold after the end is a new meeting", () => {
    const d = detector();
    d.update([teams], 0);
    d.tick(15 * S);
    d.update([], 20 * S);
    d.tick(30 * S);
    d.update([teams], 40 * S);
    expect(d.tick(55 * S)).toEqual([{ type: "start", app: "Microsoft Teams", since: 40 * S, at: 55 * S }]);
  });

  it("tracks two call apps separately", () => {
    const d = detector();
    d.update([teams], 0);
    d.update([teams, zoom], 10 * S);
    expect(d.tick(15 * S).map((e) => e.app)).toEqual(["Microsoft Teams"]);
    expect(d.tick(25 * S).map((e) => e.app)).toEqual(["Zoom"]);
  });
});

describe("nextPrompt", () => {
  const start = { type: "start", app: "Zoom", since: 0, at: 15 * S } as const;
  const end = { type: "end", app: "Zoom", since: 0, at: 99 * S } as const;
  const idle = { recording: false, busy: false, current: null };

  it("asks to record when a meeting starts and nothing is recording", () => {
    expect(nextPrompt(start, idle)).toEqual({ kind: "start", app: "Zoom" });
  });

  it("stays quiet when already recording or busy", () => {
    expect(nextPrompt(start, { ...idle, recording: true })).toBeUndefined();
    expect(nextPrompt(start, { ...idle, busy: true })).toBeUndefined();
  });

  it("asks to stop when the meeting ends during a recording", () => {
    expect(nextPrompt(end, { ...idle, recording: true })).toEqual({ kind: "stop", app: "Zoom" });
  });

  it("hides the start question when that meeting ends unanswered", () => {
    expect(nextPrompt(end, { ...idle, current: { kind: "start", app: "Zoom" } })).toBeNull();
    expect(nextPrompt(end, { ...idle, current: { kind: "start", app: "Microsoft Teams" } })).toBeUndefined();
    expect(nextPrompt(end, idle)).toBeUndefined();
  });

  it("hides the stop question when the meeting resumes", () => {
    expect(nextPrompt(start, { recording: true, busy: false, current: { kind: "stop", app: "Zoom" } })).toBeNull();
  });
});

describe("promptView", () => {
  it("names the app and offers the two answers", () => {
    const v = promptView({ kind: "start", app: "Zoom" }, "Gomnote");
    expect(v.title).toContain("Zoom");
    expect(v.appName).toBe("Gomnote");
    expect(v.timeoutMs).toBe(10_000);
    expect([v.primary.action, v.secondary.action]).toEqual(["record", "dismiss"]);
    const s = promptView({ kind: "stop", app: "Zoom" }, "Gomnote");
    expect([s.primary.action, s.secondary.action]).toEqual(["stop", "continue"]); // timeout = keep recording
  });
});
