/**
 * Tray icons outside macOS. The macOS icon is a black template image (the system tints it), invisible on
 * a dark Windows taskbar, and the tray title (the recording timer) is macOS only. So Windows shows the app
 * icon, and the same icon with a red dot while recording: visual only, never a sound (quy tắc #2).
 */
import path from "node:path";
import { nativeImage, type NativeImage } from "electron";

export interface TrayIcons {
  idle: NativeImage;
  recording: NativeImage;
}

/** Red dot in the lower right corner, with a white ring so it reads on any taskbar. Pixels are BGRA (toBitmap). */
function withDot(bmp: Buffer, size: number): Buffer {
  const out = Buffer.from(bmp);
  const c = size * 0.72;
  const r = size * 0.26;
  const ring = r + size / 16;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x + 0.5 - c, y + 0.5 - c);
      if (d > ring) continue;
      const i = (y * size + x) * 4;
      const [b, g, red] = d <= r ? [0x30, 0x3b, 0xff] : [0xff, 0xff, 0xff];
      out[i] = b;
      out[i + 1] = g;
      out[i + 2] = red;
      out[i + 3] = 0xff;
    }
  }
  return out;
}

/** The macOS icon has a margin of 100 of its 1024 px; Windows icons fill their square. */
const MARGIN = 100 / 1024;

/** Icons for the usual display scales, from assets/icon.png; null when it is missing. */
export function trayIcons(assetsDir: string): TrayIcons | null {
  const whole = nativeImage.createFromPath(path.join(assetsDir, "icon.png"));
  if (whole.isEmpty()) return null;
  const { width } = whole.getSize();
  const at = Math.round(width * MARGIN);
  const src = whole.crop({ x: at, y: at, width: width - 2 * at, height: width - 2 * at });
  const idle = nativeImage.createEmpty();
  const recording = nativeImage.createEmpty();
  for (const scaleFactor of [1, 1.25, 1.5, 2]) {
    const size = 16 * scaleFactor;
    const img = src.resize({ width: size, height: size, quality: "best" });
    idle.addRepresentation({ scaleFactor, buffer: img.toPNG() });
    const dot = nativeImage.createFromBitmap(withDot(img.toBitmap(), size), { width: size, height: size });
    recording.addRepresentation({ scaleFactor, buffer: dot.toPNG() });
  }
  return { idle, recording };
}
