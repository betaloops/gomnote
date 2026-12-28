/**
 * macOS: the installed app replaces itself (docs/design/app.md, "Self-update"). We download and verify the .zip; Electron's
 * autoUpdater (Squirrel.Mac) does the rest: it unpacks it, refuses an app not signed by the same team with the same bundle
 * id, and swaps the bundles once the app has quit. It only takes its orders from a feed, so it gets one as a local file.
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { autoUpdater } from "electron";
import { downloadUpdate, pruneInstalled } from "../../adapters/update/download.js";
import type { SelfUpdate } from "../../app/update.js";
import { isInstalled } from "./installed.js";

/** Unpacking and checking about 400 MB. */
const HANDOVER_MS = 10 * 60_000;

/** Not from source, nor opened inside the .dmg or by an account that may not write there (Squirrel would ask for a password). */
function replaceable(): boolean {
  if (process.platform !== "darwin" || !isInstalled()) return false;
  const bundle = path.resolve(process.execPath, "..", "..", "..");
  try {
    for (const p of [bundle, path.dirname(bundle)]) fs.accessSync(p, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function handOver(feed: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = (e?: Error) => {
      clearTimeout(timer);
      autoUpdater.off("update-downloaded", ok);
      autoUpdater.off("update-not-available", none);
      autoUpdater.off("error", done);
      if (e) reject(e);
      else resolve();
    };
    const ok = () => done();
    const none = () => done(new Error("the installer found nothing to install"));
    const timer = setTimeout(() => done(new Error("the installer did not answer")), HANDOVER_MS);
    autoUpdater.on("update-downloaded", ok);
    autoUpdater.on("update-not-available", none);
    autoUpdater.on("error", done);
    autoUpdater.setFeedURL({ url: pathToFileURL(feed).href });
    autoUpdater.checkForUpdates();
  });
}

export interface SelfUpdateOptions {
  /** Where downloads are kept. */
  dir: string;
  current: string;
  /** Before the windows close (quitAndInstall closes them first, `before-quit` comes after). */
  leaving: () => void;
  /** The restart did not work: quit the normal way. */
  quit: () => void;
  log: (m: string) => void;
}

/** null = this copy cannot replace itself. */
export function selfUpdate(o: SelfUpdateOptions): SelfUpdate | null {
  if (!replaceable()) return null;
  // Without a listener, an error Squirrel reports late would crash main.
  autoUpdater.on("error", (e) => o.log(`updater: ${e.message}`));
  pruneInstalled(o.dir, o.current);
  return {
    async prepare(r, file, signal) {
      const zip = await downloadUpdate(r.version, file, o.dir, { signal, log: o.log });
      const feed = path.join(o.dir, "feed.json");
      fs.writeFileSync(feed, JSON.stringify({ url: pathToFileURL(zip).href, name: r.version }));
      await handOver(feed);
    },
    restart() {
      o.log("update: restarting");
      o.leaving();
      autoUpdater.once("error", o.quit);
      autoUpdater.quitAndInstall();
    },
  };
}
