// Best stop order: the shortest drive from where the driver is, visiting every stop once (no return trip).
// A drop-off is never put before its own pickup. Pure functions so they can be tested.

/**
 * cost[i][j] = drive time from node i to node j. Node 0 is the start (the driver), nodes 1..n are stops.
 * after[j] = list of nodes that must come before node j.
 * Returns the stops (1..n) in the best order found.
 */
export function bestOrder(cost: number[][], after: number[][] = []): number[] {
  const n = cost.length - 1;
  if (n <= 0) return [];
  const pred = Array.from({ length: n + 1 }, (_, j) => (after[j] || []).filter((p) => p >= 1 && p <= n && p !== j));
  return n <= 12 ? exact(cost, n, pred) : improve(cost, greedy(cost, n, pred), pred);
}

function exact(cost: number[][], n: number, pred: number[][]): number[] {
  const full = (1 << n) - 1;
  const predMask = pred.map((ps) => ps.reduce((m, p) => m | (1 << (p - 1)), 0));
  const dp = new Float64Array((full + 1) * n).fill(Infinity);
  const from = new Int16Array((full + 1) * n).fill(-1);
  for (let j = 1; j <= n; j++) if (!predMask[j]) dp[(1 << (j - 1)) * n + (j - 1)] = cost[0][j];
  for (let mask = 1; mask <= full; mask++) {
    for (let last = 0; last < n; last++) {
      const v = dp[mask * n + last];
      if (v === Infinity) continue;
      for (let j = 0; j < n; j++) {
        const bit = 1 << j;
        if (mask & bit || (predMask[j + 1] & mask) !== predMask[j + 1]) continue;
        const nm = mask | bit, w = v + cost[last + 1][j + 1];
        if (w < dp[nm * n + j]) { dp[nm * n + j] = w; from[nm * n + j] = last; }
      }
    }
  }
  let best = -1, bestV = Infinity;
  for (let last = 0; last < n; last++) if (dp[full * n + last] < bestV) { bestV = dp[full * n + last]; best = last; }
  if (best < 0) return greedy(cost, n, pred); // impossible rules (a loop): fall back
  const order: number[] = [];
  let mask = full, cur = best;
  while (cur >= 0) {
    order.push(cur + 1);
    const prev = from[mask * n + cur];
    mask &= ~(1 << cur);
    cur = prev;
  }
  return order.reverse();
}

function greedy(cost: number[][], n: number, pred: number[][]): number[] {
  const done = new Set<number>();
  const order: number[] = [];
  let at = 0;
  while (order.length < n) {
    let pick = -1;
    for (let j = 1; j <= n; j++) {
      if (done.has(j)) continue;
      if (!pred[j].every((p) => done.has(p))) continue;
      if (pick < 0 || cost[at][j] < cost[at][pick]) pick = j;
    }
    if (pick < 0) pick = [...Array(n).keys()].map((i) => i + 1).find((j) => !done.has(j))!;
    order.push(pick); done.add(pick); at = pick;
  }
  return order;
}

export function pathCost(cost: number[][], order: number[]): number {
  let t = 0, at = 0;
  for (const j of order) { t += cost[at][j]; at = j; }
  return t;
}

function valid(order: number[], pred: number[][]): boolean {
  const pos = new Map(order.map((x, i) => [x, i]));
  return order.every((j) => pred[j].every((p) => (pos.get(p) ?? -1) < pos.get(j)!));
}

/** 2-opt and move-one-stop improvements, keeping pickup-before-drop-off. */
function improve(cost: number[][], order: number[], pred: number[][]): number[] {
  let best = order.slice(), bestC = pathCost(cost, best);
  for (let round = 0; round < 50; round++) {
    let better = false;
    for (let i = 0; i < best.length - 1; i++) {
      for (let k = i + 1; k < best.length; k++) {
        const flip = [...best.slice(0, i), ...best.slice(i, k + 1).reverse(), ...best.slice(k + 1)];
        const c = pathCost(cost, flip);
        if (c < bestC - 1e-9 && valid(flip, pred)) { best = flip; bestC = c; better = true; }
      }
    }
    for (let i = 0; i < best.length; i++) {
      for (let k = 0; k < best.length; k++) {
        if (i === k) continue;
        const moved = best.slice();
        const [x] = moved.splice(i, 1);
        moved.splice(k, 0, x);
        const c = pathCost(cost, moved);
        if (c < bestC - 1e-9 && valid(moved, pred)) { best = moved; bestC = c; better = true; }
      }
    }
    if (!better) break;
  }
  return best;
}

/** Straight-line distance in km (used when there's no Google key). */
export function km(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const r = (d: number) => (d * Math.PI) / 180;
  const dLat = r(b.lat - a.lat), dLng = r(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
