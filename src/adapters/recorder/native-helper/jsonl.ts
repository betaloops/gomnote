/**
 * JSON-lines transport for the recorder protocol (protocol.ts).
 *
 * Unused by the v1 in-process recorder; it is the seam for a future native
 * capture helper: helper stdout → JsonlDecoder → RecorderSink.
 *
 * Framing: one JSON object per line. A `pcm` line is immediately followed by
 * exactly n × 4 bytes of float32 LE samples.
 */
import type { RecorderMessage } from "../../../core/recorder.js";

export function encodeMessage(msg: RecorderMessage, pcm?: Float32Array): Buffer {
  const line = Buffer.from(`${JSON.stringify(msg)}\n`, "utf8");
  if (msg.t !== "pcm") return line;
  if (!pcm || pcm.length !== msg.n) throw new Error(`pcm message needs ${msg.n} samples`);
  const body = Buffer.alloc(pcm.length * 4);
  for (let i = 0; i < pcm.length; i++) body.writeFloatLE(pcm[i]!, i * 4);
  return Buffer.concat([line, body]);
}

export class JsonlDecoder {
  private buf: Buffer = Buffer.alloc(0);
  private header: Extract<RecorderMessage, { t: "pcm" }> | null = null;

  /** Feed bytes; returns every complete message (with its PCM for pcm lines). */
  push(chunk: Buffer): { msg: RecorderMessage; pcm?: Float32Array }[] {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    const out: { msg: RecorderMessage; pcm?: Float32Array }[] = [];
    for (;;) {
      if (this.header) {
        const need = this.header.n * 4;
        if (this.buf.length < need) break;
        const pcm = new Float32Array(this.header.n);
        for (let i = 0; i < pcm.length; i++) pcm[i] = this.buf.readFloatLE(i * 4);
        out.push({ msg: this.header, pcm });
        this.buf = this.buf.subarray(need);
        this.header = null;
        continue;
      }
      const nl = this.buf.indexOf(0x0a);
      if (nl < 0) break;
      const line = this.buf.toString("utf8", 0, nl).trim();
      this.buf = this.buf.subarray(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line) as RecorderMessage;
      if (msg.t === "pcm") this.header = msg;
      else out.push({ msg });
    }
    return out;
  }
}
