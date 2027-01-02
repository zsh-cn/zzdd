import type { CollisionWorld } from '../world/collision';

/**
 * Coarse navigation grid built specifically for ground vehicle hull widths (~3.9m).
 * Infantry waypoint graphs route through 3m doorways that tanks physically cannot enter;
 * this grid validates node footprints and inter-node edges (no diagonal corner cuts).
 */
export class VehicleNavGrid {
  readonly cellSize = 12;
  readonly halfCells: number;
  readonly dim: number;
  private open: Uint8Array;
  private edgeMask: Uint8Array; // bit 0: -z, 1: +x, 2: +z, 3: -x (to open cardinal neighbor)
  private clearanceBonus: Float32Array;
  private col: CollisionWorld;

  constructor(collision: CollisionWorld) {
    this.col = collision;
    const maxCenter = Math.min(312, collision.boundsHalfSize - 16);
    this.halfCells = Math.floor(maxCenter / this.cellSize);
    this.dim = this.halfCells * 2 + 1;
    const n = this.dim * this.dim;
    this.open = new Uint8Array(n);
    this.edgeMask = new Uint8Array(n);
    this.clearanceBonus = new Float32Array(n);

    for (let iz = 0; iz < this.dim; iz++) {
      for (let ix = 0; ix < this.dim; ix++) {
        const wx = this.cellToWorld(ix), wz = this.cellToWorld(iz);
        if (!this.hullFits(wx, wz, 0) || !this.hullFits(wx, wz, Math.PI * 0.5)) continue;
        const idx = this.index(ix, iz);
        this.open[idx] = 1;
        const probe = { x: wx, z: wz };
        const extraClear = !collision.pushCircleOut(probe, collision.terrainHeight(wx, wz), 2.4, 3.1);
        this.clearanceBonus[idx] = extraClear ? 2.5 : 0;
      }
    }

    const dirs = [[0, -1], [1, 0], [0, 1], [-1, 0]];
    for (let iz = 0; iz < this.dim; iz++) {
      for (let ix = 0; ix < this.dim; ix++) {
        const idx = this.index(ix, iz);
        if (!this.open[idx]) continue;
        for (let d = 0; d < 4; d++) {
          const nx = ix + dirs[d][0], nz = iz + dirs[d][1];
          if (!this.inBounds(nx, nz) || !this.open[this.index(nx, nz)]) continue;
          const mx = (this.cellToWorld(ix) + this.cellToWorld(nx)) * 0.5;
          const mz = (this.cellToWorld(iz) + this.cellToWorld(nz)) * 0.5;
          const yaw = Math.atan2(-dirs[d][0], -dirs[d][1]);
          // Quarter-way checks ensure no thin wall between cell centers is crossed.
          const q1x = this.cellToWorld(ix) * 0.75 + this.cellToWorld(nx) * 0.25;
          const q1z = this.cellToWorld(iz) * 0.75 + this.cellToWorld(nz) * 0.25;
          const q3x = this.cellToWorld(ix) * 0.25 + this.cellToWorld(nx) * 0.75;
          const q3z = this.cellToWorld(iz) * 0.25 + this.cellToWorld(nz) * 0.75;
          if (this.hullFits(mx, mz, yaw) && this.hullFits(q1x, q1z, yaw) && this.hullFits(q3x, q3z, yaw)) {
            this.edgeMask[idx] |= 1 << d;
          }
        }
      }
    }
  }

  private index(ix: number, iz: number): number { return iz * this.dim + ix; }
  private inBounds(ix: number, iz: number): boolean { return ix >= 0 && iz >= 0 && ix < this.dim && iz < this.dim; }
  private cellToWorld(ix: number): number { return (ix - this.halfCells) * this.cellSize; }
  private worldToCellCoord(v: number): number { return Math.round(v / this.cellSize) + this.halfCells; }

  private hullFits(x: number, z: number, yaw: number): boolean {
    const col = this.col;
    const lim = col.boundsHalfSize - 8;
    if (Math.abs(x) > lim || Math.abs(z) > lim) return false;
    const sinY = Math.sin(yaw), cosY = Math.cos(yaw);
    const groundY = col.terrainHeight(x, z);
    for (const lz of [-2.3, 0, 2.3]) {
      const pt = { x: x + lz * sinY, z: z + lz * cosY };
      if (col.pushCircleOut(pt, groundY, 2.4, 1.95)) return false;
    }
    return true;
  }

  private neighborAllowed(ix: number, iz: number, dx: number, dz: number): boolean {
    if (!this.inBounds(ix + dx, iz + dz) || !this.open[this.index(ix + dx, iz + dz)]) return false;
    const idx = this.index(ix, iz);
    const mask = this.edgeMask[idx];
    // Cardinal bit mapping: -z=0 (dz=-1), +x=1 (dx=1), +z=2 (dz=1), -x=3 (dx=-1)
    const cardBit = (cx: number, cz: number) => (cz === -1 ? 0 : cx === 1 ? 1 : cz === 1 ? 2 : 3);
    if (dx === 0 || dz === 0) return (mask & (1 << cardBit(dx, dz))) !== 0;
    // Diagonal: both adjacent cardinal edges must be traversable from current cell (prevents corner cutting).
    return (mask & (1 << cardBit(dx, 0))) !== 0 && (mask & (1 << cardBit(0, dz))) !== 0;
  }

  /** Nearest vehicle-accessible grid cell to a world point (spiral ring search). */
  nearestOpenCell(x: number, z: number, maxRing = 12): { ix: number; iz: number } | null {
    const cx = Math.max(0, Math.min(this.dim - 1, this.worldToCellCoord(x)));
    const cz = Math.max(0, Math.min(this.dim - 1, this.worldToCellCoord(z)));
    if (this.open[this.index(cx, cz)]) return { ix: cx, iz: cz };
    let best: { ix: number; iz: number } | null = null;
    let bestD = Infinity;
    for (let r = 1; r <= maxRing; r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
          if (Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
          const ix = cx + dx, iz = cz + dz;
          if (!this.inBounds(ix, iz) || !this.open[this.index(ix, iz)]) continue;
          const wx = this.cellToWorld(ix), wz = this.cellToWorld(iz);
          const d = (wx - x) ** 2 + (wz - z) ** 2;
          if (d < bestD) { bestD = d; best = { ix, iz }; }
        }
      }
      if (best && bestD < (r * this.cellSize * 0.75) ** 2) return best;
    }
    return best;
  }

  nearestOpenPoint(x: number, z: number): { x: number; z: number } {
    const c = this.nearestOpenCell(x, z, 14);
    return c ? { x: this.cellToWorld(c.ix), z: this.cellToWorld(c.iz) } : { x, z };
  }

  nearbyOpenPoints(x: number, z: number, radius: number): { x: number; z: number }[] {
    const out: { x: number; z: number }[] = [];
    const rCells = Math.ceil(radius / this.cellSize);
    const cx = this.worldToCellCoord(x), cz = this.worldToCellCoord(z);
    for (let iz = Math.max(0, cz - rCells); iz <= Math.min(this.dim - 1, cz + rCells); iz++) {
      for (let ix = Math.max(0, cx - rCells); ix <= Math.min(this.dim - 1, cx + rCells); ix++) {
        if (!this.open[this.index(ix, iz)]) continue;
        const wx = this.cellToWorld(ix), wz = this.cellToWorld(iz);
        if (Math.hypot(wx - x, wz - z) <= radius) out.push({ x: wx, z: wz });
      }
    }
    return out;
  }

  /** A* over hull-safe grid cells; returns world points ending at the closest reachable cell to the goal. */
  findPath(sx: number, sz: number, ex: number, ez: number, maxExpand = 3500): { x: number; z: number }[] {
    const start = this.nearestOpenCell(sx, sz, 10);
    const goal = this.nearestOpenCell(ex, ez, 14);
    if (!start || !goal) return [{ x: sx, z: sz }, { x: ex, z: ez }];
    const n = this.dim * this.dim;
    const startIdx = this.index(start.ix, start.iz);
    const goalIdx = this.index(goal.ix, goal.iz);
    if (startIdx === goalIdx) return [{ x: this.cellToWorld(goal.ix), z: this.cellToWorld(goal.iz) }];

    const gScore = new Float32Array(n).fill(Infinity);
    const fScore = new Float32Array(n).fill(Infinity);
    const cameFrom = new Int32Array(n).fill(-1);
    const closed = new Uint8Array(n);
    const heap: number[] = [];
    const gxW = this.cellToWorld(goal.ix), gzW = this.cellToWorld(goal.iz);
    const heuristic = (idx: number) => {
      const ix = (idx % this.dim), iz = Math.floor(idx / this.dim);
      return Math.hypot(this.cellToWorld(ix) - gxW, this.cellToWorld(iz) - gzW);
    };
    const push = (id: number) => {
      heap.push(id);
      let i = heap.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (fScore[heap[p]] <= fScore[heap[i]]) break;
        const t = heap[p]; heap[p] = heap[i]; heap[i] = t; i = p;
      }
    };
    const pop = (): number => {
      const top = heap[0], last = heap.pop()!;
      if (heap.length > 0) {
        heap[0] = last;
        let i = 0;
        for (;;) {
          const l = i * 2 + 1, r = l + 1;
          let m = i;
          if (l < heap.length && fScore[heap[l]] < fScore[heap[m]]) m = l;
          if (r < heap.length && fScore[heap[r]] < fScore[heap[m]]) m = r;
          if (m === i) break;
          const t = heap[m]; heap[m] = heap[i]; heap[i] = t; i = m;
        }
      }
      return top;
    };

    gScore[startIdx] = 0;
    fScore[startIdx] = heuristic(startIdx);
    push(startIdx);
    let expanded = 0, found = false, closestIdx = startIdx, bestH = heuristic(startIdx);
    const dirs = [[0, -1], [1, 0], [0, 1], [-1, 0], [1, -1], [1, 1], [-1, 1], [-1, -1]];

    while (heap.length > 0 && expanded < maxExpand) {
      const cur = pop();
      if (closed[cur]) continue;
      closed[cur] = 1;
      const hCur = heuristic(cur);
      if (hCur < bestH) { bestH = hCur; closestIdx = cur; }
      if (cur === goalIdx) { found = true; break; }
      expanded++;
      const cx = cur % this.dim, cz = Math.floor(cur / this.dim);
      for (const [dx, dz] of dirs) {
        if (!this.neighborAllowed(cx, cz, dx, dz)) continue;
        const nb = this.index(cx + dx, cz + dz);
        if (closed[nb]) continue;
        const stepCost = (dx !== 0 && dz !== 0 ? 1.4142 : 1) * this.cellSize - this.clearanceBonus[nb];
        const tentative = gScore[cur] + stepCost;
        if (tentative < gScore[nb]) {
          gScore[nb] = tentative;
          cameFrom[nb] = cur;
          fScore[nb] = tentative + heuristic(nb);
          push(nb);
        }
      }
    }

    const targetIdx = found ? goalIdx : closestIdx;
    const ids: number[] = [];
    let cur = targetIdx;
    while (cur !== -1) { ids.push(cur); cur = cameFrom[cur]; }
    ids.reverse();
    const out: { x: number; z: number }[] = [];
    for (const id of ids) {
      const pt = { x: this.cellToWorld(id % this.dim), z: this.cellToWorld(Math.floor(id / this.dim)) };
      const prev = out[out.length - 1];
      if (!prev || Math.hypot(prev.x - pt.x, prev.z - pt.z) > 1) out.push(pt);
    }
    return out;
  }
}
