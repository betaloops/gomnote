/**
 * Dev tool: run a command with the API keys saved in the app (secrets.json, Keychain-encrypted).
 *
 *   ./scripts/with-keys.sh npm run cli -- run meeting.m4a --llm openai
 *
 * Only Electron's safeStorage can decrypt them, so the CLI run from a terminal never sees them.
 * This does what the app does for its own CLI children (main.ts childEnv): decrypt, then pass
 * them in the child's environment. Keys are never printed, written, or put on a command line.
 * A key already in the shell's environment is replaced by the app's, as in the app.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { app, safeStorage } from "electron";
import { APP, appSupportDir } from "../core/app.js";
import { loadConfig } from "../core/config.js";
import { CUSTOM } from "../core/custom.js";
import { API_PROVIDER_IDS, API_PROVIDERS } from "../adapters/llm/apis.js";
import { KeyStore } from "../app/settings.js";

const sep = process.argv.indexOf("--");
const cmd = sep >= 0 ? process.argv.slice(sep + 1) : [];
if (!cmd.length) {
  console.error("usage: scripts/with-keys.sh <command> [args…]");
  process.exit(2);
}

// Same name as the app (main.ts): safeStorage's Keychain entry is named after it.
app.setName(APP.name);
// Never share the running app's profile folder.
app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), `${APP.id}-keys-`)));
app.dock?.hide();

void app.whenReady().then(() => {
  const file = path.join(appSupportDir(), "secrets.json");
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const loaded: string[] = [];
  for (const p of API_PROVIDER_IDS) {
    const k = new KeyStore(file, safeStorage, API_PROVIDERS[p].keyField).get();
    if (k) {
      env[API_PROVIDERS[p].env] = k;
      loaded.push(API_PROVIDERS[p].env);
    }
  }
  const appConfig = path.join(appSupportDir(), "config.json");
  const cfg = loadConfig(fs.existsSync(appConfig) ? appConfig : undefined);
  const sk = new KeyStore(file, safeStorage, "sonioxApiKey").get();
  if (sk) {
    env[cfg.asr.soniox.apiKeyEnv] = sk;
    loaded.push(cfg.asr.soniox.apiKeyEnv);
  }
  for (const { keyEnv, keyField } of Object.values(CUSTOM)) {
    const ck = new KeyStore(file, safeStorage, keyField).get();
    if (!ck) continue;
    env[keyEnv] = ck;
    loaded.push(keyEnv);
  }
  console.error(`[with-keys] ${loaded.length ? loaded.join(", ") : "no key saved in the app"}`);

  const child = spawn(cmd[0]!, cmd.slice(1), { stdio: "inherit", env });
  child.on("error", (e) => {
    console.error(`[with-keys] ${e.message}`);
    app.exit(127);
  });
  child.on("exit", (code, signal) => app.exit(code ?? (signal ? 1 : 0)));
});
