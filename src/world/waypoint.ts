import type { CollisionWorld } from './collision';

export interface Waypoint {
  id: number;
  x: number;
  y: number;
  z: number;
  neighbors: number[];
  costs: number[];
}

export class WaypointGraph {
  nodes: Waypoint[] = [];
  private spatial = new Map<string, number[]>();
  private cellSize = 24;
  private collisionRef: CollisionWorld | null = null;

  private key(cx: number, cz: number): string {
    return `${cx},${cz}`;
  }

  private addNodeToSpatial(node: Waypoint): void {
    const cx = Math.floor(node.x / this.cellSize);
    const cz = Math.floor(node.z / this.cellSize);
    const k = this.key(cx, cz);
    let arr = this.spatial.get(k);
    if (!arr) { arr = []; this.spatial.set(k, arr); }
    arr.push(node.id);
  }

  build(collision: CollisionWorld, halfExtent: number, spacing = 12, extraPoints: { x: number; z: number }[] = []): void {
    this.nodes = [];
    this.spatial.clear();
    this.collisionRef = collision;
    const raw: { x: number; y: number; z: number }[] = [];

    const tryAdd = (x: number, z: number, isAnchor: boolean) => {
      let px = x, pz = z;
      const isClear = (tx: number, tz: number) => {
        const ty = collision.terrainHeight(tx, tz);
        return !collision.isPointInsideSolid(tx, ty + 1.1, tz) && !collision.isPointInsideSolid(tx, ty + 1.95, tz);
      };
      if (!isClear(px, pz)) {
        if (!isAnchor) return;
        // Anchor inside a prop/solid: search nearby free offsets instead of placing a node in a wall
        let found = false;
        for (let r = 2; r <= 8 && !found; r += 2) {
          for (let a = 0; a < 8; a++) {
            const candX = x + Math.cos((a / 8) * Math.PI * 2) * r;
            const candZ = z + Math.sin((a / 8) * Math.PI * 2) * r;
            if (isClear(candX, candZ)) { px = candX; pz = candZ; found = true; break; }
          }
        }
        if (!found) return;
      }
      const y = collision.terrainHeight(px, pz);
      raw.push({ x: px, y, z: pz });
    };

    for (let gx = -halfExtent; gx <= halfExtent; gx += spacing) {
      for (let gz = -halfExtent; gz <= halfExtent; gz += spacing) {
        // Deterministic jitter so lines don't create robotic march columns
        const jx = Math.sin(gx * 12.9898 + gz * 78.233) * 2.2;
        const jz = Math.cos(gx * 39.346 + gz * 11.135) * 2.2;
        tryAdd(gx + jx, gz + jz, false);
      }
    }
    for (const p of extraPoints) {
      tryAdd(p.x, p.z, true);
    }

    for (const p of raw) {
      this.nodes.push({ id: this.nodes.length, x: p.x, y: p.y, z: p.z, neighbors: [], costs: [] });
      this.addNodeToSpatial(this.nodes[this.nodes.length - 1]);
    }

    // Connect neighbors within 1.6 * spacing with passable segment samples
    const maxDist = spacing * 1.65;
    for (let i = 0; i < this.nodes.length; i++) {
      const a = this.nodes[i];
      const cx = Math.floor(a.x / this.cellSize);
      const cz = Math.floor(a.z / this.cellSize);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          const bucket = this.spatial.get(this.key(cx + dx, cz + dz));
          if (!bucket) continue;
          for (const j of bucket) {
            if (j <= i) continue;
            const b = this.nodes[j];
            const dist = Math.hypot(b.x - a.x, b.z - a.z);
            if (dist > maxDist) continue;
            // Height jump guard (avoid hopping across roofs/floors via air)
            const dy = Math.abs(b.y - a.y);
            if (dy > 2.4) continue;
            if (this.isWalkableSegment(collision, a.x, a.y, a.z, b.x, b.y, b.z)) {
              const cost = Math.hypot(dist, dy * 1.5);
              a.neighbors.push(j); a.costs.push(cost);
              b.neighbors.push(i); b.costs.push(cost);
            }
          }
        }
      }
    }

    this.connectAndPruneComponents(collision);
  }

  /** Add door-aligned bridge edges between disconnected graph islands, then restrict spatial lookup to the main connected network. */
  private connectAndPruneComponents(collision: CollisionWorld): void {
    const n = this.nodes.length;
    if (!n) return;
    const parent = new Int32Array(n);
    const size = new Int32Array(n).fill(1);
    for (let i = 0; i < n; i++) parent[i] = i;
    const find = (x: number): number => {
      let r = x;
      while (parent[r] !== r) r = parent[r];
      let cur = x;
      while (parent[cur] !== cur) { const next = parent[cur]; parent[cur] = r; cur = next; }
      return r;
    };
    const union = (a: number, b: number) => {
      let ra = find(a), rb = find(b);
      if (ra === rb) return;
      if (size[ra] < size[rb]) { const t = ra; ra = rb; rb = t; }
      parent[rb] = ra; size[ra] += size[rb];
    };
    for (const a of this.nodes) {
      for (const nb of a.neighbors) union(a.id, nb);
    }

    // Gather candidate cross-component links through nearby spatial cells (within ~48m).
    const candidates: { a: number; b: number; d: number }[] = [];
    const seenPair = new Set<string>();
    for (let i = 0; i < n; i++) {
      const a = this.nodes[i];
      const ri = find(i);
      const cx = Math.floor(a.x / this.cellSize), cz = Math.floor(a.z / this.cellSize);
      for (let dz = -2; dz <= 2; dz++) {
        for (let dx = -2; dx <= 2; dx++) {
          const bucket = this.spatial.get(this.key(cx + dx, cz + dz));
          if (!bucket) continue;
          for (const j of bucket) {
            if (j <= i || find(j) === ri) continue;
            const b = this.nodes[j];
            const d = Math.hypot(b.x - a.x, b.z - a.z);
            if (d > 48 || Math.abs(b.y - a.y) > 2.4) continue;
            const k = `${i}_${j}`;
            if (seenPair.has(k)) continue;
            seenPair.add(k);
            candidates.push({ a: i, b: j, d });
          }
        }
      }
    }
    candidates.sort((x, y) => x.d - y.d);
    const maxLinks = Math.min(candidates.length, 1600);
    for (let c = 0; c < maxLinks; c++) {
      const { a: ia, b: ib } = candidates[c];
      const ra = find(ia), rb = find(ib);
      if (ra === rb) continue;
      const a = this.nodes[ia], b = this.nodes[ib];
      if (!this.isWideWalkable(collision, a.x, a.y, a.z, b.x, b.y, b.z)) continue;
      // Verified doorway/corridor segment is safe even when longer than normal grid neighbor spacing.
      a.neighbors.push(ib); a.costs.push(candidates[c].d);
      b.neighbors.push(ia); b.costs.push(candidates[c].d);
      union(ia, ib);
    }

    // Find dominant root and exclude any remaining sealed micro-pockets from nearestNode snapping.
    let bestRoot = -1, bestSize = 0;
    for (let i = 0; i < n; i++) {
      const r = find(i);
      if (size[r] > bestSize) { bestSize = size[r]; bestRoot = r; }
    }
    this.spatial.clear();
    for (let i = 0; i < n; i++) {
      if (find(i) === bestRoot) this.addNodeToSpatial(this.nodes[i]);
    }
  }

  private isWideWalkable(collision: CollisionWorld, ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    if (!this.isWalkableSegment(collision, ax, ay, az, bx, by, bz)) return false;
    const dx = bx - ax, dz = bz - az;
    const len = Math.hypot(dx, dz);
    if (len < 0.5) return true;
    const nx = (-dz / len) * 0.55, nz = (dx / len) * 0.55;
    for (const s of [1, -1]) {
      const ox = ax + nx * s, oz = az + nz * s, ex = bx + nx * s, ez = bz + nz * s;
      const ddx = ex - ox, ddz = ez - oz;
      if (collision.raycast(ox, ay + 1.05, oz, ddx, (by - ay), ddz, len - 0.08)) return false;
      if (collision.raycast(ox, ay + 1.65, oz, ddx, (by - ay), ddz, len - 0.08)) return false;
    }
    return true;
  }

  private isWalkableSegment(collision: CollisionWorld, ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    // Exact analytic ray checks at knee/waist and chest height so thin walls between samples are never missed
    const d1x = bx - ax, d1y = (by + 1.0) - (ay + 1.0), d1z = bz - az;
    const len1 = Math.hypot(d1x, d1y, d1z);
    if (len1 > 0.1) {
      const hit1 = collision.raycast(ax, ay + 1.0, az, d1x, d1y, d1z, len1 - 0.05);
      if (hit1) return false;
      const hit2 = collision.raycast(ax, ay + 1.8, az, d1x, d1y * 1.1, d1z, len1 - 0.05);
      if (hit2) return false;
    }
    const steps = Math.max(2, Math.ceil(Math.hypot(bx - ax, bz - az) / 3.0));
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      const x = ax + (bx - ax) * t;
      const z = az + (bz - az) * t;
      const linY = ay + (by - ay) * t;
      const groundY = collision.terrainHeight(x, z);
      // Guard against steep cliff drops relative to linear height interpolation
      if (Math.abs(groundY - linY) > 3.5) return false;
    }
    return true;
  }

  nearestNode(x: number, z: number, maxSearchR = 60): number {
    let bestId = -1;
    let bestD = maxSearchR * maxSearchR;
    const cx = Math.floor(x / this.cellSize);
    const cz = Math.floor(z / this.cellSize);
    const span = Math.ceil(maxSearchR / this.cellSize);
    for (let dx = -span; dx <= span; dx++) {
      for (let dz = -span; dz <= span; dz++) {
        const bucket = this.spatial.get(this.key(cx + dx, cz + dz));
        if (!bucket) continue;
        for (const id of bucket) {
          const n = this.nodes[id];
          const d = (n.x - x) ** 2 + (n.z - z) ** 2;
          if (d < bestD) { bestD = d; bestId = id; }
        }
      }
    }
    return bestId;
  }

  private nearestConnectedNode(x: number, z: number, preferY?: number): number {
    const cx = Math.floor(x / this.cellSize), cz = Math.floor(z / this.cellSize);
    const span = 2; // 5x5 cells (~120m box) so unreachable wall pockets prefer a slightly farther line-of-sight node
    let bestId = -1, bestScore = Infinity;
    for (let dz = -span; dz <= span; dz++) {
      for (let dx = -span; dx <= span; dx++) {
        const bucket = this.spatial.get(this.key(cx + dx, cz + dz));
        if (!bucket) continue;
        for (const id of bucket) {
          const nd = this.nodes[id];
          const dSq = (nd.x - x) ** 2 + (nd.z - z) ** 2;
          if (dSq > 60 * 60) continue;
          let penalty = 0;
          if (preferY !== undefined && this.collisionRef) {
            const clear = this.collisionRef.hasLineOfSight(x, preferY + 1.1, z, nd.x, nd.y + 1.1, nd.z);
            if (!clear) penalty = 24 * 24;
          }
          const score = dSq + penalty;
          if (score < bestScore) { bestScore = score; bestId = id; }
        }
      }
    }
    return bestId >= 0 ? bestId : this.nearestNode(x, z, 120);
  }

  findPath(sx: number, sz: number, ex: number, ez: number, maxExpand = 6000): { x: number; y: number; z: number }[] {
    if (this.nodes.length === 0) return [{ x: ex, y: 0, z: ez }];
    const startId = this.nearestConnectedNode(sx, sz, this.collisionRef ? this.collisionRef.terrainHeight(sx, sz) : undefined);
    const goalId = this.nearestConnectedNode(ex, ez, this.collisionRef ? this.collisionRef.terrainHeight(ex, ez) : undefined);
    if (startId < 0 || goalId < 0) return [{ x: ex, y: 0, z: ez }];
    if (startId === goalId) return [{ x: ex, y: this.nodes[goalId].y, z: ez }];

    const n = this.nodes.length;
    const gScore = new Float32Array(n).fill(Infinity);
    const cameFrom = new Int32Array(n).fill(-1);
    const closed = new Uint8Array(n);

    // Simple binary min heap of node IDs ordered by fScore
    const fScore = new Float32Array(n).fill(Infinity);
    const heap: number[] = [];
    const goalNode = this.nodes[goalId];
    const heuristic = (id: number) => {
      const nd = this.nodes[id];
      return Math.hypot(nd.x - goalNode.x, nd.z - goalNode.z);
    };
    const heapPush = (id: number) => {
      heap.push(id);
      let i = heap.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (fScore[heap[p]] <= fScore[heap[i]]) break;
        const tmp = heap[p]; heap[p] = heap[i]; heap[i] = tmp;
        i = p;
      }
    };
    const heapPop = (): number => {
      const top = heap[0];
      const last = heap.pop()!;
      if (heap.length > 0) {
        heap[0] = last;
        let i = 0;
        const len = heap.length;
        while (true) {
          let l = i * 2 + 1, r = l + 1, smallest = i;
          if (l < len && fScore[heap[l]] < fScore[heap[smallest]]) smallest = l;
          if (r < len && fScore[heap[r]] < fScore[heap[smallest]]) smallest = r;
          if (smallest === i) break;
          const tmp = heap[smallest]; heap[smallest] = heap[i]; heap[i] = tmp;
          i = smallest;
        }
      }
      return top;
    };

    gScore[startId] = 0;
    fScore[startId] = heuristic(startId);
    heapPush(startId);

    let expanded = 0;
    let found = false;
    let closestNodeId = startId;
    let bestH = heuristic(startId);
    while (heap.length > 0 && expanded < maxExpand) {
      const cur = heapPop();
      if (closed[cur]) continue;
      closed[cur] = 1;
      const hCur = heuristic(cur);
      if (hCur < bestH) { bestH = hCur; closestNodeId = cur; }
      if (cur === goalId) { found = true; break; }
      expanded++;
      const cn = this.nodes[cur];
      for (let k = 0; k < cn.neighbors.length; k++) {
        const nb = cn.neighbors[k];
        if (closed[nb]) continue;
        const tentative = gScore[cur] + cn.costs[k];
        if (tentative < gScore[nb]) {
          cameFrom[nb] = cur;
          gScore[nb] = tentative;
          fScore[nb] = tentative + heuristic(nb);
          heapPush(nb);
        }
      }
    }

    const targetNodeId = found ? goalId : closestNodeId;
    const pathIds: number[] = [];
    let cur = targetNodeId;
    while (cur !== -1) {
      pathIds.push(cur);
      cur = cameFrom[cur];
    }
    pathIds.reverse();

    // String-pull smoothing over intermediate nodes
    const out: { x: number; y: number; z: number }[] = [];
    let anchorIdx = 0;
    // Skip first node if it's behind us relative to next node
    if (pathIds.length > 1) {
      const n1 = this.nodes[pathIds[1]];
      const n0 = this.nodes[pathIds[0]];
      const d1 = (n1.x - sx) ** 2 + (n1.z - sz) ** 2;
      if (d1 < (n0.x - sx) ** 2 + (n0.z - sz) ** 2 + 4) anchorIdx = 1;
    }
    out.push({ x: this.nodes[pathIds[anchorIdx]].x, y: this.nodes[pathIds[anchorIdx]].y, z: this.nodes[pathIds[anchorIdx]].z });

    let i = anchorIdx + 1;
    while (i < pathIds.length) {
      const anchor = out[out.length - 1];
      const aNode = this.nodes[pathIds[anchorIdx]];
      let furthest = i;
      for (let j = Math.min(pathIds.length - 1, i + 3); j > i; j--) {
        const cand = this.nodes[pathIds[j]];
        const cGround = cand.y;
        if (Math.abs(cGround - aNode.y) < 2.0) {
          // Verify straight segment is actually walkable so smoothing never cuts across walls/corners
          if (this.collisionRef && this.isWalkableSegment(this.collisionRef, aNode.x, aNode.y, aNode.z, cand.x, cand.y, cand.z)) {
            furthest = j;
            break;
          }
        }
      }
      const target = this.nodes[pathIds[furthest]];
      if (out.length === 0 || Math.hypot(target.x - anchor.x, target.z - anchor.z) > 1) {
        out.push({ x: target.x, y: target.y, z: target.z });
      }
      anchorIdx = furthest;
      i = furthest + 1;
    }

    if (found || out.length === 0) {
      const last = out[out.length - 1];
      if (!last || Math.hypot(last.x - ex, last.z - ez) > 2) out.push({ x: ex, y: goalNode.y, z: ez });
    }
    return out;
  }
}
