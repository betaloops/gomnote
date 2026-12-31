/**
 * Electron's fuses for the app people install: switches inside the binary, off for good once it is signed.
 *
 *   node scripts/fuses.mjs <Name>.app | <Name>.exe      before signing: this changes the binary
 *
 * Out of the box any program on the computer can start the app with its own code (`ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS`,
 * `--inspect`), and the system then grants that code the app's permissions: microphone, system audio, automation.
 * The app needs none of the three: the CLI runs in utility processes (src/app/cli-runner.ts).
 * Only installed builds: the dev bundle keeps its signature, which its permissions are tied to.
 */
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { flipFuses, FuseState, FuseV1Options as F, FuseVersion, getCurrentFuseWire } from "@electron/fuses";

export const FUSES = {
  [F.RunAsNode]: false,
  [F.EnableNodeOptionsEnvironmentVariable]: false,
  [F.EnableNodeCliInspectArguments]: false,
  // As Electron ships them. No asar (stage-app.mjs), so nothing for the two asar fuses to check.
  [F.EnableCookieEncryption]: false,
  [F.EnableEmbeddedAsarIntegrityValidation]: false,
  [F.OnlyLoadAppFromAsar]: false,
  [F.LoadBrowserProcessSpecificV8Snapshot]: false,
  [F.GrantFileProtocolExtraPrivileges]: true,
  [F.WasmTrapHandlers]: true,
};

/** Sets every fuse, then reads them back. An Electron with a fuse not listed above stops here: decide on it first. */
export async function setFuses(app) {
  await flipFuses(app, { version: FuseVersion.V1, strictlyRequireAllFuses: true, ...FUSES });
  const now = await getCurrentFuseWire(app);
  for (const [f, on] of Object.entries(FUSES))
    if (now[f] !== (on ? FuseState.ENABLE : FuseState.DISABLE)) throw new Error(`fuse ${F[f]} is not ${on ? "on" : "off"} in ${app}`);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error("usage: node scripts/fuses.mjs <app>");
  await setFuses(process.argv[2]);
}
