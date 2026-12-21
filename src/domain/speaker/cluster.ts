/**
 * Speaker clustering of window embeddings. Pure, unit-tested.
 *
 * Agglomerative, centroid linkage on L2-normalised embeddings: a cluster is the sum of its
 * members' vectors, similarity is the cosine between sums. Merge the most similar pair
 * until no pair reaches `threshold`. Then clusters with less than `minSec` of speech are
 * folded into their nearest large cluster: a 3-second "speaker" is almost always a laugh,
 * a cough or a window straddling two people, not a person.
 */

export interface ClusterOptions {
  /** Stop merging when the best centroid cosine is below this. */
  threshold: number;
  /** Clusters with less total duration (seconds) are folded into the nearest bigger one. */
  minSec: number;
}

function dot(a: Float64Array, b: Float64Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}

function cos(a: Float64Array, b: Float64Array): number {
  return dot(a, b) / (Math.sqrt(dot(a, a) * dot(b, b)) || 1);
}

/**
 * Labels 0..k-1 for each embedding, ordered by first appearance (label 0 speaks first).
 * `weights` = duration (s) each window stands for.
 */
export function clusterEmbeddings(embs: ArrayLike<number>[], weights: number[], opt: ClusterOptions): number[] {
  const n = embs.length;
  if (!n) return [];
  const sums: (Float64Array | null)[] = embs.map((e) => Float64Array.from(e));
  const weight = [...weights];
  const parent = Array.from({ length: n }, (_, i) => i);
  // Full similarity matrix + per-row nearest neighbour cache.
  const sim = new Float32Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const s = cos(sums[i]!, sums[j]!);
      sim[i * n + j] = s;
      sim[j * n + i] = s;
    }
  }
  const nn = new Int32Array(n).fill(-1);
  const nnSim = new Float32Array(n).fill(-Infinity);
  const rescan = (i: number) => {
    let best = -1;
    let bs = -Infinity;
    for (let j = 0; j < n; j++) {
      if (j === i || !sums[j]) continue;
      const s = sim[i * n + j]!;
      if (s > bs) {
        bs = s;
        best = j;
      }
    }
    nn[i] = best;
    nnSim[i] = bs;
  };
  for (let i = 0; i < n; i++) rescan(i);

  for (;;) {
    let a = -1;
    let bs = -Infinity;
    for (let i = 0; i < n; i++) {
      if (sums[i] && nn[i]! >= 0 && nnSim[i]! > bs) {
        bs = nnSim[i]!;
        a = i;
      }
    }
    if (a < 0 || bs < opt.threshold) break;
    const b = nn[a]!;
    const sa = sums[a]!;
    const sb = sums[b]!;
    for (let k = 0; k < sa.length; k++) sa[k] = sa[k]! + sb[k]!;
    sums[b] = null;
    weight[a] = weight[a]! + weight[b]!;
    parent[b] = a;
    for (let j = 0; j < n; j++) {
      if (j === a || !sums[j]) continue;
      const s = cos(sa, sums[j]!);
      sim[a * n + j] = s;
      sim[j * n + a] = s;
    }
    for (let j = 0; j < n; j++) {
      if (!sums[j]) continue;
      if (j === a || nn[j] === a || nn[j] === b) rescan(j);
      else if (sim[j * n + a]! > nnSim[j]!) {
        nn[j] = a;
        nnSim[j] = sim[j * n + a]!;
      }
    }
  }

  const root = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  let roots = [...new Set(Array.from({ length: n }, (_, i) => root(i)))];
  // Fold small clusters into the most similar big one (if any cluster is big enough).
  const big = roots.filter((r) => weight[r]! >= opt.minSec);
  if (big.length) {
    for (const r of roots) {
      if (weight[r]! >= opt.minSec) continue;
      let best = big[0]!;
      for (const g of big) if (cos(sums[r]!, sums[g]!) > cos(sums[r]!, sums[best]!)) best = g;
      parent[r] = best;
    }
    roots = big;
  }
  const first = new Map<number, number>();
  const labels = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const r = root(i);
    if (!first.has(r)) first.set(r, first.size);
    labels[i] = first.get(r)!;
  }
  return labels;
}
