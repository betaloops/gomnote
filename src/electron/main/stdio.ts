/**
 * stdout / stderr of the main process may be a terminal that is gone: scripts/run-app.sh hands `open` the tty it was run
 * from, and closing that terminal (or VS Code killing it) makes every later write throw EIO, which crashed the app as an
 * "Uncaught Exception" on the next console.log (seen at "Tạo lại ghi chú"). The log is only for whoever watches
 * the terminal; nothing depends on it. So a broken stream is dropped for good, never thrown into the app.
 */
const BROKEN = new Set(["EIO", "EPIPE", "ENXIO", "EBADF", "ERR_STREAM_DESTROYED"]);

export function ignoreBrokenStdio(): void {
  for (const s of [process.stdout, process.stderr]) {
    let broken = false;
    const write = s.write.bind(s) as (...a: unknown[]) => boolean;
    s.write = ((...a: unknown[]) => {
      if (broken) return true;
      try {
        return write(...a);
      } catch (e) {
        if (!BROKEN.has((e as NodeJS.ErrnoException).code ?? "")) throw e;
        broken = true;
        return true;
      }
    }) as typeof s.write;
    // Asynchronous failures (pipes) come as an 'error' event: without a listener that is an uncaught exception too.
    s.on("error", (e: NodeJS.ErrnoException) => {
      if (BROKEN.has(e.code ?? "")) broken = true;
    });
  }
}
