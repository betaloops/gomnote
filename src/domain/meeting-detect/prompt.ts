/**
 * Meeting detection, step 2: what the popup shows for a detector event (pure, tested).
 * The popup only asks: recording starts or stops when the user clicks, never by itself.
 * Unanswered for PROMPT_TIMEOUT_MS (a bar counts down; hovering pauses it) = the safe answer
 * (`secondary`: "Bỏ qua" / "Tiếp tục ghi").
 *
 *   "start", not recording           → "Ghi âm cuộc họp?"
 *   "end", recording                 → "Cuộc họp đã kết thúc? Dừng ghi?"
 *   "start" while the stop question for that app is up → the meeting resumed: hide it
 *   "end" while the start question for that app is up  → hide it
 */
import type { DetectEvent } from "./detector.js";
import { t } from "../../core/i18n/index.js";

export interface Prompt {
  kind: "start" | "stop";
  app: string;
}

export type PromptAction = "record" | "dismiss" | "stop" | "continue";

const PROMPT_TIMEOUT_MS = 10_000;

export interface PromptView {
  kind: Prompt["kind"];
  /** Whose popup this is (APP.name): the user sees it over the call app. */
  appName: string;
  /** Status line next to the name: why this popup is here. */
  badge: string;
  /** Auto-answer `secondary` after this long. */
  timeoutMs: number;
  title: string;
  primary: { label: string; action: PromptAction };
  secondary: { label: string; action: PromptAction };
}

export function isPromptAction(v: unknown): v is PromptAction {
  return v === "record" || v === "dismiss" || v === "stop" || v === "continue";
}

/** The popup after `e`: a prompt to show, null = hide it, undefined = leave it as it is. */
export function nextPrompt(e: DetectEvent, s: { recording: boolean; busy: boolean; current: Prompt | null }): Prompt | null | undefined {
  const cur = s.current;
  if (e.type === "start") {
    if (s.recording || s.busy) return cur?.kind === "stop" && cur.app === e.app ? null : undefined;
    return { kind: "start", app: e.app };
  }
  if (s.recording) return { kind: "stop", app: e.app };
  return cur?.kind === "start" && cur.app === e.app ? null : undefined;
}

export function promptView(p: Prompt, appName: string): PromptView {
  const common = { appName, timeoutMs: PROMPT_TIMEOUT_MS };
  return p.kind === "start"
    ? {
        ...common,
        kind: "start",
        badge: t("Meeting detected"),
        title: t("{app} is in a meeting", { app: p.app }),
        primary: { label: t("Record"), action: "record" },
        secondary: { label: t("Dismiss"), action: "dismiss" },
      }
    : {
        ...common,
        kind: "stop",
        badge: t("Recording"),
        title: t("Has the {app} meeting ended?", { app: p.app }),
        primary: { label: t("Stop recording"), action: "stop" },
        secondary: { label: t("Keep recording"), action: "continue" },
      };
}
