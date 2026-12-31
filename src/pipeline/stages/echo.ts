/**
 * Before ASR: without headphones the mic also has the other side's words. They are taken out here (adapters/echo/cancel.ts),
 * so whisper neither writes them as the user's nor loses what the user said over them. No whisper in RAM yet.
 */
import { timed, type RunContext } from "../stage.js";

/** Never fatal: without it the mic is transcribed as recorded, and the note says what headphones are for. */
export async function echoStage(ctx: RunContext): Promise<void> {
  const file = (track: "me" | "them") => ctx.input.tracks.find((x) => x.track === track)?.file;
  const [me, them] = [file("me"), file("them")];
  if (!ctx.cfg.echo.enabled || !me || !them) return;
  ctx.emit({ t: "echo", done: 0, total: 0 });
  ctx.mic = await timed(ctx, "decode_me", () => ctx.deps.loadAudio(me));
  try {
    const mic = ctx.mic;
    const r = await timed(ctx, "echo", async () =>
      ctx.deps.cancelEcho(ctx.cfg, mic, await ctx.deps.loadAudio(them), {
        log: ctx.log,
        onProgress: (done, total) => ctx.emit({ t: "echo", done, total }),
      }),
    );
    ctx.echo = r ? "removed" : "none";
    if (!r) return;
    ctx.mic = r.pcm;
    ctx.log(`echo: removed from ${Math.round(r.sec)}s of the mic, transcribed again`);
  } catch (e) {
    ctx.log(`echo failed: ${(e as Error).message}`);
  }
}
