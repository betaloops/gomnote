/** What a meeting is shown as. Pure, tested (test/electron/status.test.ts); the views call ui.ts `statusOf`. */

interface Now {
  recording: { id: string } | null;
  processing: { id: string } | null;
  queue: string[];
}

/**
 * Effective status, including the queue (main knows; session.json says "stopped"). Only main knows what is being recorded:
 * "recording" of any other meeting was read before it stopped, or could not be replaced (disk full).
 */
export function statusIn<T extends string>(
  m: { id: string; status: T },
  now: Now | null,
): Exclude<T, "recording"> | "recording" | "processing" | "queued" | "stopped" {
  if (now?.recording?.id === m.id) return "recording";
  if (now?.processing?.id === m.id) return "processing";
  if (now?.queue.includes(m.id)) return "queued";
  return m.status === "recording" ? "stopped" : (m.status as Exclude<T, "recording">);
}
