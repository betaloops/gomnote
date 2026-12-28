/**
 * The way from the app's children (the CLI making a note, the near-live worker) to the project's own models without giving them the
 * account: a listener on 127.0.0.1, random port, that takes `POST /<secret>/complete` (text) and `/<secret>/transcribe` (a piece of
 * audio) and passes them on. The app adds the token (app/cloud-llm.ts).
 * Anything else gets 404. Nothing is kept or logged.
 */
import { randomBytes } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { CloudForm } from "../../core/cloud.js";
import { HttpError } from "../../core/errors.js";

/** The longest prompt the server takes, with room for the escapes of JSON; also more than its longest audio. */
const MAX_BYTES = 4_000_000;

export interface LlmRelay {
  /** With the secret: whoever has it can use the account's models, nothing else of the account. */
  url: string;
  close: () => void;
}

/** Who does the work: the app, with the account's token. */
export interface RelayTo {
  complete: (request: string, signal: AbortSignal) => Promise<ReadableStream<Uint8Array>>;
  transcribe: (form: CloudForm, signal: AbortSignal) => Promise<unknown>;
}

export async function listenForLlm(to: RelayTo, log: (m: string) => void): Promise<LlmRelay> {
  const path = `/${randomBytes(32).toString("base64url")}`;
  const server = http.createServer((req, res) => {
    const what = (["complete", "transcribe"] as const).find((x) => req.url === `${path}/${x}`);
    if (req.method !== "POST" || !what) {
      res.writeHead(404, { Connection: "close" }).end();
      return;
    }
    const gone = new AbortController();
    res.on("close", () => gone.abort());
    void (async () => {
      const fail = (status: number, code: string) =>
        res
          .writeHead(status, { "Content-Type": "application/json", Connection: "close" })
          .end(JSON.stringify({ error: { code, message: code } }));
      try {
        const parts: Buffer[] = [];
        let size = 0;
        for await (const c of req as AsyncIterable<Buffer>) {
          size += c.length;
          if (size > MAX_BYTES) return fail(413, "too_large");
          parts.push(c);
        }
        if (what === "transcribe") {
          const heard = await to.transcribe({ type: req.headers["content-type"] ?? "", body: Buffer.concat(parts) }, gone.signal);
          res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(heard));
          return;
        }
        const answer = await to.complete(Buffer.concat(parts).toString("utf8"), gone.signal);
        res.writeHead(200, { "Content-Type": "application/x-ndjson" });
        for await (const c of answer as unknown as AsyncIterable<Uint8Array>) res.write(c);
        res.end();
      } catch (e) {
        if (gone.signal.aborted) return;
        log(`llm relay: ${(e as Error).message}`);
        if (res.headersSent)
          res.destroy(); // the reader sees that it broke off
        else if (e instanceof HttpError) fail(e.status, e.code ?? "");
        else fail(502, "offline");
      }
    })();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  server.unref();
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}
