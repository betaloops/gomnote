/**
 * Capture renderer: the in-process recorder (desktopCapturer). Lives in a
 * hidden window with no UI, so the visible app window can be closed, reloaded
 * or crash without interrupting a recording. Main drives it with
 * executeJavaScript("window.capture.start(...)").
 *
 * Plain script (no imports), wrapped in an IIFE so it shares no globals with
 * the app UI script (both compile in one TS program).
 *
 * Capture graph — ONE AudioContext at 16 kHz for both tracks, so me/them share
 * a clock and stay sample-aligned with each other:
 *
 *   mic (getUserMedia, no voice processing) ─▶ worklet "me"   ─┐
 *   loopback (getDisplayMedia)              ─▶ worklet "them" ─┴─▶ 100 ms chunks
 *     ─▶ RecorderMessage {t:"pcm", track, ms, n} + Float32Array ─▶ main
 *
 * `ms` comes from the audio clock (no jitter), anchored to wall time. If the
 * audio clock falls >1 s behind the wall clock (sleep, device restart) the
 * anchor jumps forward, so the writer pads the gap with silence.
 */

(() => {
  const RATE = 16000;
  const CHUNK = 1600; // 100 ms

  const WORKLET = `
  class Chunker extends AudioWorkletProcessor {
    constructor() { super(); this.buf = new Float32Array(${CHUNK}); this.fill = 0; }
    process(inputs) {
      const ch = inputs[0] && inputs[0][0];
      for (let i = 0; i < 128; i++) {
        this.buf[this.fill++] = ch ? ch[i] : 0; // disconnected input = silence
        if (this.fill === ${CHUNK}) {
          this.port.postMessage({ end: currentFrame + i + 1, pcm: this.buf }, [this.buf.buffer]);
          this.buf = new Float32Array(${CHUNK});
          this.fill = 0;
        }
      }
      return true;
    }
  }
  registerProcessor("chunker", Chunker);
  `;

  /**
   * The call app (Teams/Meet/Zoom) owns the mic at the same time. We must not
   * change its configuration: NO voice processing (AEC/NS/AGC/voice isolation).
   * Requesting any of these makes Chromium open the mic through macOS's
   * VoiceProcessingIO unit, which fights the call app's own processing and can
   * silence one side mid-meeting. With all of them off, Chromium uses the plain
   * HAL input unit, a passive extra client of the device.
   * (macOS has no Windows-style "communications role"; VPIO is its equivalent.)
   */
  const MIC_PROCESSING_OFF = {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    voiceIsolation: false,
  } as const;
  const MIC_CONSTRAINTS: MediaStreamConstraints = {
    audio: { ...MIC_PROCESSING_OFF, channelCount: 1 } as MediaTrackConstraints,
    video: false,
  };

  /** Processing that ended up ON despite the constraints (empty = OK). */
  function micProcessingOn(t: MediaStreamTrack): string[] {
    const s = t.getSettings() as Record<string, unknown>;
    return Object.keys(MIC_PROCESSING_OFF).filter((k) => s[k] === true);
  }

  class Capture {
    private ctx: AudioContext | null = null;
    private nodes: Partial<Record<Track, AudioWorkletNode>> = {};
    private sources: Partial<Record<Track, MediaStreamAudioSourceNode>> = {};
    private streams: Partial<Record<Track, MediaStream>> = {};
    private startEpoch = 0;
    /** wall ms (epoch, Date.now() clock) of audio-clock time 0 */
    private anchor = 0;
    private level: Record<Track, number> = { me: 0, them: 0 };
    private running = false;
    private micRetry: number | null = null;
    private deviceTimer: number | null = null;

    async start(startEpochMs: number): Promise<{ ok: boolean; error?: string }> {
      if (this.running) return { ok: true };
      this.startEpoch = startEpochMs;
      try {
        // sinkId {type:"none"}: the context renders WITHOUT opening any output
        // device. During recording the app must not play anything: loopback
        // captures everything sent to the speakers, our own output included.
        // (sinkId is in Chromium since 110 but not yet in the TS DOM lib.)
        const ctx = new AudioContext({ sampleRate: RATE, latencyHint: "playback", sinkId: { type: "none" } } as AudioContextOptions);
        this.ctx = ctx;
        const url = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
        await ctx.audioWorklet.addModule(url);
        URL.revokeObjectURL(url);
        // Worklets must be pulled by the graph: route them into a muted gain
        // (destination is the "none" sink, so nothing reaches any device).
        const sink = ctx.createGain();
        sink.gain.value = 0;
        sink.connect(ctx.destination);
        for (const track of ["me", "them"] as const) {
          const node = new AudioWorkletNode(ctx, "chunker", {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            channelCount: 1,
            channelCountMode: "explicit",
            channelInterpretation: "speakers",
          });
          node.port.onmessage = (e: MessageEvent<{ end: number; pcm: Float32Array }>) => this.onChunk(track, e.data);
          node.connect(sink);
          this.nodes[track] = node;
        }
        await ctx.resume();
        console.info(
          `audio context: ${ctx.sampleRate} Hz, state=${ctx.state}, sink=${JSON.stringify((ctx as unknown as { sinkId: unknown }).sinkId)}`,
        );
        // Wall time must be Date.now(), the clock main's startEpochMs comes from. NOT
        // performance.timeOrigin + performance.now(): on macOS that clock stops while the Mac
        // sleeps, so after a few hours of sleep since the app opened it runs hours behind,
        // every `ms` comes out negative and the aligner drops every chunk (silent meeting,
        // "No speech was recognized"). performance.now() only measures the short gap here.
        const ts = ctx.getOutputTimestamp();
        const perfNow = performance.now();
        this.anchor =
          ts.performanceTime && ts.contextTime !== undefined
            ? Date.now() - (perfNow - ts.performanceTime) - ts.contextTime * 1000
            : Date.now() - ctx.currentTime * 1000;
        this.running = true;

        // Side by side: neither side's first words wait for the other device.
        // Loopback first: getDisplayMedia needs the user activation of this call, which does not last.
        await Promise.all([this.attachSystem(), this.attachMic()]);
        navigator.mediaDevices.ondevicechange = () => this.onDeviceChange();
        return { ok: true };
      } catch (e) {
        await this.stop();
        return { ok: false, error: (e as Error).message };
      }
    }

    async stop(): Promise<void> {
      this.running = false;
      navigator.mediaDevices.ondevicechange = null;
      if (this.micRetry !== null) clearTimeout(this.micRetry);
      if (this.deviceTimer !== null) clearTimeout(this.deviceTimer);
      this.micRetry = this.deviceTimer = null;
      for (const t of ["me", "them"] as const) this.detach(t);
      for (const n of Object.values(this.nodes)) n.disconnect();
      this.nodes = {};
      await this.ctx?.close().catch(() => {});
      this.ctx = null;
      this.level = { me: 0, them: 0 };
      window.bridge.send({ t: "level", me: 0, them: 0 });
    }

    private detach(track: Track): void {
      this.sources[track]?.disconnect();
      for (const t of this.streams[track]?.getTracks() ?? []) t.stop();
      delete this.sources[track];
      delete this.streams[track];
    }

    private connect(track: Track, stream: MediaStream): void {
      if (!this.ctx || !this.nodes[track]) return;
      const src = this.ctx.createMediaStreamSource(stream);
      src.connect(this.nodes[track]);
      this.sources[track] = src;
      this.streams[track] = stream;
    }

    private warn(code: CaptureWarn): void {
      window.bridge.send({ t: "warn", code });
    }

    /**
     * Onboarding: is "System Audio Recording" allowed? Opens loopback for a moment and closes it
     * (nothing is recorded). The first call makes macOS ask. Denied = the track comes back already
     * ended (see attachSystem), or ends right away. Never while recording (main checks).
     */
    async probeSystemAudio(): Promise<"granted" | "denied"> {
      if (this.running) return "granted";
      let stream: MediaStream;
      try {
        // 1 frame a second: it resolves after a second, time for a refusal to end the track (not tried faster).
        stream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: { width: 16, height: 16, frameRate: 1 } });
      } catch (e) {
        console.warn("probe: getDisplayMedia failed", e);
        return "denied";
      }
      const audio = stream.getAudioTracks()[0];
      let ok = !!audio && audio.readyState === "live";
      if (ok) {
        await new Promise((r) => setTimeout(r, 700));
        ok = audio!.readyState === "live";
      }
      for (const t of stream.getTracks()) t.stop();
      return ok ? "granted" : "denied";
    }

    /** Loopback via getDisplayMedia; main grants it with audio:'loopback'. */
    private async attachSystem(): Promise<void> {
      let stream: MediaStream;
      try {
        // It resolves with the first frame, one frame interval later, and the sound waits for that: at 1 frame a second
        // the other side's first second was lost.
        stream = await navigator.mediaDevices.getDisplayMedia({
          audio: true,
          video: { width: 16, height: 16, frameRate: 5 },
        });
      } catch (e) {
        console.warn("getDisplayMedia failed", e);
        this.warn("no-system-audio");
        return;
      }
      // The video track is required by getDisplayMedia but unused. It is kept
      // alive (not stopped) so the capture session — and its audio — stays open.
      const audio = stream.getAudioTracks()[0];
      // Without the "System Audio Recording" permission macOS hands back an
      // audio track that is already ended and never delivers samples, silently.
      if (!audio || audio.readyState === "ended") {
        this.warn("no-system-audio");
        for (const t of stream.getTracks()) t.stop();
        return;
      }
      console.info(`system audio: "${audio.label}" state=${audio.readyState} muted=${audio.muted}`);
      audio.onended = () => {
        if (this.running) this.warn("no-system-audio");
      };
      this.connect("them", stream);
    }

    private async attachMic(): Promise<void> {
      if (!this.running) return;
      try {
        const stream = await navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS);
        const t = stream.getAudioTracks()[0];
        if (t) {
          console.info(`mic: "${t.label}" state=${t.readyState} muted=${t.muted} ${JSON.stringify(t.getSettings())}`);
          const on = micProcessingOn(t);
          if (on.length) {
            // Better to lose the "me" track than to mute the user in their call.
            console.error(`mic processing ON (${on.join(", ")}): releasing the mic`);
            for (const x of stream.getTracks()) x.stop();
            this.warn("no-mic");
            return;
          }
          t.onended = () => {
            if (!this.running) return;
            this.warn("device-changed");
            this.reattachMic();
          };
        }
        this.connect("me", stream);
      } catch (e) {
        console.warn("getUserMedia failed", e);
        this.warn("no-mic");
        this.micRetry = window.setTimeout(() => {
          this.micRetry = null;
          void this.attachMic();
        }, 5000);
      }
    }

    private reattachMic(): void {
      this.detach("me");
      void this.attachMic();
    }

    /** Default input changed (AirPods, USB mic…): follow it. Gap = silence (worklet keeps running). */
    private onDeviceChange(): void {
      if (this.deviceTimer !== null) clearTimeout(this.deviceTimer);
      this.deviceTimer = window.setTimeout(() => {
        this.deviceTimer = null;
        if (!this.running) return;
        this.warn("device-changed");
        this.reattachMic();
      }, 800);
    }

    /** Consecutive all-zero mic chunks while a mic is attached. */
    private micZero = 0;

    private onChunk(track: Track, d: { end: number; pcm: Float32Array }): void {
      if (!this.running) return;
      // A real microphone always has a noise floor. Exact digital zeros for 3 s
      // mean macOS is withholding the mic (permission denied), not a quiet room.
      if (track === "me" && this.sources.me) {
        if (d.pcm.every((v) => v === 0)) {
          if (++this.micZero === 30) this.warn("no-mic");
        } else this.micZero = 0;
      }
      const startSec = (d.end - d.pcm.length) / RATE;
      let wall = this.anchor + startSec * 1000;
      // Audio clock stalled (sleep / device restart): re-anchor so time keeps
      // matching the meeting and the writer pads the gap with silence.
      const expected = Date.now() - (d.pcm.length / RATE) * 1000; // same clock as the anchor (see start)
      if (expected - wall > 1000) {
        this.anchor += expected - wall;
        wall = expected;
      }
      const ms = Math.round(wall - this.startEpoch);
      window.bridge.send({ t: "pcm", track, ms, n: d.pcm.length }, d.pcm);

      let s = 0;
      for (let i = 0; i < d.pcm.length; i++) s += d.pcm[i]! * d.pcm[i]!;
      const db = 10 * Math.log10(s / d.pcm.length + 1e-12);
      this.level[track] = Math.max(0, Math.min(1, (db + 60) / 60));
      if (track === "me") window.bridge.send({ t: "level", me: this.level.me, them: this.level.them });
    }
  }

  window.capture = new Capture();
})();
