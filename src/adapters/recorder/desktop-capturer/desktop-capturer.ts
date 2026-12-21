/**
 * The v1 recorder source (CLAUDE.md "Settled decisions": desktopCapturer, no native module): the app's hidden
 * capture window (electron/renderer/capture.ts) records the mic with getUserMedia and the system audio with
 * getDisplayMedia `audio: "loopback"`, both into one 16 kHz AudioContext, and sends RecorderMessages over IPC
 * (rec:msg) to the RecordingSession. This is the main-process side: the capture permissions, and starting,
 * stopping and probing the window.
 *
 * The only adapter that needs Electron (test/architecture/layers.test.ts: only electron/ may import it).
 */
import { desktopCapturer, session as electronSession, type BrowserWindow, type WebContents } from "electron";
import type { RecorderSource } from "../../../core/recorder.js";

export class DesktopCaptureSource implements RecorderSource {
  readonly label = "desktop";

  /**
   * `window`: the capture window (null = not open yet). `screenVideo`: give getDisplayMedia a screen source
   * instead of the window's own frame (<PREFIX>_CAPTURE_VIDEO=screen, if Electron changes behaviour).
   */
  constructor(
    private readonly window: () => BrowserWindow | null,
    private readonly o: { screenVideo: boolean },
  ) {}

  /** Media permissions for the capture window only. Once, before the window loads. */
  installPermissions(): void {
    const ses = electronSession.defaultSession;
    const isCapture = (wc: WebContents | null) => !!this.window() && wc?.id === this.window()!.webContents.id;
    ses.setPermissionRequestHandler((wc, perm, cb) => cb(isCapture(wc) && (perm === "media" || perm === "display-capture")));
    ses.setPermissionCheckHandler((wc, perm) => isCapture(wc) && (perm === "media" || perm === "display-capture"));
    // System audio: macOS ≥ 14.2 uses the CoreAudio tap ("System Audio Recording"
    // permission). Video is required by getDisplayMedia; we hand it the capture
    // window's own frame so no "Screen Recording" permission is needed.
    ses.setDisplayMediaRequestHandler((req, cb) => {
      const mf = this.window()?.webContents.mainFrame;
      if (!req.frame || !mf || req.frame.processId !== mf.processId || req.frame.routingId !== mf.routingId) {
        cb({}); // only the hidden capture window may capture
        return;
      }
      if (!this.o.screenVideo && req.frame) {
        cb({ video: req.frame, audio: "loopback" });
        return;
      }
      desktopCapturer.getSources({ types: ["screen"] }).then(
        (s) => (s[0] ? cb({ video: s[0], audio: "loopback" }) : cb({})),
        () => cb({}),
      );
    });
  }

  /** Start capturing in the window (also after the window reloaded mid-recording: the aligner pads the gap). */
  async attach(startEpochMs: number): Promise<{ ok: boolean; error?: string }> {
    const w = this.window();
    if (!w) return { ok: false, error: "no capture window" };
    // userGesture=true: getDisplayMedia requires transient activation.
    return (await w.webContents.executeJavaScript(`window.capture.start(${startEpochMs})`, true)) as { ok: boolean; error?: string };
  }

  async start(_sink: unknown, startEpochMs: number): Promise<void> {
    const r = await this.attach(startEpochMs);
    if (!r.ok) throw new Error(r.error ?? "capture failed");
  }

  async stop(): Promise<void> {
    await this.window()?.webContents.executeJavaScript("window.capture.stop()");
  }

  /**
   * Is system audio allowed? There is no public API for that permission, so the window opens loopback for a
   * moment (capture.ts probeSystemAudio). The first probe makes macOS ask. Null: no window.
   */
  async probeSystemAudio(): Promise<"granted" | "denied" | null> {
    const w = this.window();
    if (!w || w.isDestroyed()) return null;
    // userGesture=true: getDisplayMedia requires transient activation.
    return (await w.webContents.executeJavaScript("window.capture.probeSystemAudio()", true)) as "granted" | "denied";
  }
}
