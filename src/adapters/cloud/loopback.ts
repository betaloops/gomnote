/**
 * The end of a browser sign-in: a listener on 127.0.0.1 (random port) that takes one `GET /callback` with the right
 * `state`, answers with a page saying to go back to the app, and closes. Anything else gets 404 and changes nothing.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";

export type CallbackResult = { code: string } | { error: string };

export interface Loopback {
  redirectUri: string;
  result: Promise<CallbackResult>;
  close: () => void;
}

/** `page`: the text shown in the browser (code-generated, escaped here all the same). */
export async function listenForCallback(state: string, page: (ok: boolean) => string): Promise<Loopback> {
  let done!: (r: CallbackResult) => void;
  const result = new Promise<CallbackResult>((r) => {
    done = r;
  });
  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method !== "GET" || u.pathname !== "/callback" || u.searchParams.get("state") !== state) {
      res.writeHead(404, { Connection: "close" }).end();
      return;
    }
    const code = u.searchParams.get("code");
    res
      .writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
        "Cache-Control": "no-store",
        Connection: "close",
      })
      .end(html(page(!!code)));
    server.close();
    done(code ? { code } : { error: u.searchParams.get("error") ?? "failed" });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    redirectUri: `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`,
    result,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}

function html(text: string): string {
  const safe = text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return `<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark"><title>${safe}</title><body style="font:16px system-ui;display:grid;place-items:center;min-height:90vh;text-align:center"><p>${safe}</p>`;
}
