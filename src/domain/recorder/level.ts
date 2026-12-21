/** Level meter value as the capture window computes it: RMS in dBFS mapped −60…0 → 0…1. */
export function levelOf(pcm: Float32Array): number {
  if (!pcm.length) return 0;
  let s = 0;
  for (let i = 0; i < pcm.length; i++) s += pcm[i]! * pcm[i]!;
  const db = 10 * Math.log10(s / pcm.length + 1e-12);
  return Math.max(0, Math.min(1, (db + 60) / 60));
}
