/**
 * Who runs the CLI: a terminal, or the app, which starts it as an Electron utility process (app/cli-runner.ts).
 * Such a process talks to the app through `process.parentPort`, a global: nothing of electron is imported here.
 * It differs from plain Node in three ways this file hides:
 *   - it does not end when there is nothing left to do: `exit` must be called;
 *   - output still in the pipe is lost on `process.exit` (messages are not): `exit` waits for it;
 *   - it has no stdin, so the app asks a worker to stop with a message (`onStop`).
 */
interface ParentPort {
  postMessage(m: unknown): void;
  on(ev: "message", fn: (e: { data: unknown }) => void): unknown;
}

const port = (process as { parentPort?: ParentPort }).parentPort ?? null;

/** Sends a message to the app; null when run from a terminal. */
export const toApp: ((m: unknown) => void) | null = port && ((m) => port.postMessage(m));

/** `fn` once this process should wind down: asked by the app or a signal; from a terminal also when stdin closes. */
export function onStop(fn: () => void): void {
  for (const sig of ["SIGTERM", "SIGINT"] as const) process.once(sig, fn);
  if (port) {
    port.on("message", (e) => {
      if ((e.data as { t?: unknown } | null)?.t === "stop") fn();
    });
    return;
  }
  process.stdin.on("end", fn);
  process.stdin.resume();
}

/** Ends the process once everything printed has been handed over. */
export async function exit(code: number): Promise<never> {
  await Promise.all([process.stdout, process.stderr].map((s) => new Promise<void>((r) => s.write("", () => r()))));
  process.exit(code);
}
