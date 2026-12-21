/**
 * Meeting detection, step 1: a call app
 * (Teams, Zoom: `meetingDetect.apps`, matched by bundle id prefix) holding the microphone means a
 * meeting. Input = what tools/mic-watch prints (CoreAudio: which processes run input); pure, tested.
 *
 *   held continuously ≥ minMs           → "start" (a mic blip never gets here; a mic test may: the popup only asks)
 *   released for ≥ endGraceMs           → "end" (shorter gaps, e.g. a device switch, are ignored)
 *
 * Only detects: what to do with it is prompt.ts (step 2). Browser meetings (step 3) come in
 * through `update(…, web)`: browser.ts reads the tabs of a browser that holds the mic.
 */

export interface CallApp {
  /** Shown to the user: "Microsoft Teams". */
  name: string;
  /** Bundle id prefix: "com.microsoft.teams" covers com.microsoft.teams2 and its .helper. */
  bundle: string;
}

export interface MicApp {
  pid: number;
  /** "" for processes without a bundle (command-line tools). */
  bundle: string;
}

export type MicLine = { t: "mic"; apps: MicApp[] } | { t: "error"; msg: string };

/** One line of mic-watch output; null for anything else (blank, garbage). */
export function parseMicLine(line: string): MicLine | null {
  let v: unknown;
  try {
    v = JSON.parse(line);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (o.t === "error") return { t: "error", msg: String(o.msg ?? "") };
  if (o.t !== "mic" || !Array.isArray(o.apps)) return null;
  const apps: MicApp[] = [];
  for (const a of o.apps as unknown[]) {
    if (!a || typeof a !== "object") continue;
    const r = a as Record<string, unknown>;
    apps.push({ pid: Number(r.pid ?? -1), bundle: typeof r.bundle === "string" ? r.bundle : "" });
  }
  return { t: "mic", apps };
}

export function callAppOf(apps: readonly CallApp[], bundle: string): CallApp | null {
  if (!bundle) return null;
  return apps.find((a) => a.bundle && bundle.startsWith(a.bundle)) ?? null;
}

export type DetectEvent =
  | { type: "start"; app: string; since: number; at: number }
  | { type: "end"; app: string; since: number; at: number };

interface Hold {
  since: number;
  releasedAt: number | null;
  confirmed: boolean;
}

export interface DetectorOptions {
  apps: readonly CallApp[];
  minMs: number;
  endGraceMs: number;
}

export class MeetingDetector {
  private readonly holds = new Map<string, Hold>();

  constructor(private readonly o: DetectorOptions) {}

  /**
   * A new mic-watch snapshot (the full list of processes running input), plus meetings found
   * another way while the mic is on (`web`: "Google Meet" from a browser tab, browser.ts).
   */
  update(mic: readonly MicApp[], now: number, web: readonly string[] = []): DetectEvent[] {
    const on = new Set<string>(web);
    for (const m of mic) {
      const a = callAppOf(this.o.apps, m.bundle);
      if (a) on.add(a.name);
    }
    for (const name of on) {
      const h = this.holds.get(name);
      if (!h) this.holds.set(name, { since: now, releasedAt: null, confirmed: false });
      else h.releasedAt = null;
    }
    for (const [name, h] of this.holds) if (!on.has(name) && h.releasedAt === null) h.releasedAt = now;
    return this.tick(now);
  }

  /** Call regularly (mic-watch only prints on change): timers run out here. */
  tick(now: number): DetectEvent[] {
    const ev: DetectEvent[] = [];
    for (const [app, h] of this.holds) {
      if (h.releasedAt !== null) {
        if (now - h.releasedAt >= this.o.endGraceMs) {
          this.holds.delete(app);
          if (h.confirmed) ev.push({ type: "end", app, since: h.since, at: h.releasedAt });
        }
      } else if (!h.confirmed && now - h.since >= this.o.minMs) {
        h.confirmed = true;
        ev.push({ type: "start", app, since: h.since, at: now });
      }
    }
    return ev;
  }

  /** Call apps on the mic right now (confirmed or not), for the settings status line. */
  holding(): { app: string; since: number; confirmed: boolean }[] {
    return [...this.holds].filter(([, h]) => h.releasedAt === null).map(([app, h]) => ({ app, since: h.since, confirmed: h.confirmed }));
  }

  /** Confirmed meetings (started, not yet ended; includes ones inside the end grace). */
  active(): { app: string; since: number }[] {
    return [...this.holds].filter(([, h]) => h.confirmed).map(([app, h]) => ({ app, since: h.since }));
  }
}
