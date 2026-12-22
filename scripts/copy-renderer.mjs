#!/usr/bin/env node
/** Part of `npm run build:app`: the renderer's HTML and CSS next to its compiled JS (no `cp`: npm uses cmd.exe on Windows). */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = path.join(root, "src/electron/renderer");
const out = path.join(root, "dist/electron/renderer");
fs.mkdirSync(out, { recursive: true });
for (const f of fs.readdirSync(src)) if (f.endsWith(".html") || f.endsWith(".css")) fs.copyFileSync(path.join(src, f), path.join(out, f));
