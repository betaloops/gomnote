/**
 * assets/icon.png → assets/icon.ico, the icon of the Windows executable, window and taskbar. Run once when the icon
 * changes, and commit the result: npx electron scripts/make-ico.mjs
 *
 * Runs in Electron for its image code (no image package needed). The macOS icon has a margin around the tile, which Windows
 * icons do not: cut off here. Sizes up to 64 are bitmaps, which every Windows program reads; 256 is a PNG, as Windows expects.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, nativeImage } from "electron";

const assets = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../assets");
const SIZES = [16, 20, 24, 32, 40, 48, 64, 256];
/** Margin of icon.png: 100 of 1024 px. */
const MARGIN = 100 / 1024;

/** 32-bit bitmap as an icon holds it: header with twice the height, BGRA rows from the bottom up, then an empty mask. */
function dib(image, size) {
  const px = image.toBitmap({ scaleFactor: 1 });
  const head = Buffer.alloc(40);
  head.writeUInt32LE(40, 0);
  head.writeInt32LE(size, 4);
  head.writeInt32LE(size * 2, 8);
  head.writeUInt16LE(1, 12);
  head.writeUInt16LE(32, 14);
  const rows = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const from = (y * size + x) * 4;
      const to = ((size - 1 - y) * size + x) * 4;
      const a = px[from + 3];
      // The image code multiplies colours by alpha; an icon holds them as they are.
      for (let c = 0; c < 3; c++) rows[to + c] = a ? Math.min(255, Math.round((px[from + c] * 255) / a)) : 0;
      rows[to + 3] = a;
    }
  }
  const mask = Buffer.alloc(Math.ceil(size / 32) * 4 * size);
  return Buffer.concat([head, rows, mask]);
}

function make() {
  const whole = nativeImage.createFromPath(path.join(assets, "icon.png"));
  const { width } = whole.getSize();
  const at = Math.round(width * MARGIN);
  const tile = whole.crop({ x: at, y: at, width: width - 2 * at, height: width - 2 * at });
  const images = SIZES.map((size) => {
    const image = tile.resize({ width: size, height: size, quality: "best" });
    return size === 256 ? image.toPNG() : dib(image, size);
  });

  const dir = Buffer.alloc(6 + 16 * SIZES.length);
  dir.writeUInt16LE(1, 2);
  dir.writeUInt16LE(SIZES.length, 4);
  let offset = dir.length;
  SIZES.forEach((size, i) => {
    const e = 6 + 16 * i;
    dir.writeUInt8(size % 256, e); // 0 = 256
    dir.writeUInt8(size % 256, e + 1);
    dir.writeUInt16LE(1, e + 4);
    dir.writeUInt16LE(32, e + 6);
    dir.writeUInt32LE(images[i].length, e + 8);
    dir.writeUInt32LE(offset, e + 12);
    offset += images[i].length;
  });
  fs.writeFileSync(path.join(assets, "icon.ico"), Buffer.concat([dir, ...images]));
  console.log(`assets/icon.ico: ${SIZES.join(", ")} px, ${offset} bytes`);
  app.quit();
}

// Not awaited: Electron is ready only once this file has finished loading.
app
  .whenReady()
  .then(make)
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
