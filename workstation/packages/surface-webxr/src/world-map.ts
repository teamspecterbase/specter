import * as THREE from 'three';

/**
 * Where a body can stand, walk and see, worked out from the environment's own triangles.
 *
 * The scene is sampled into small columns around the starting point. A spot is standable when it
 * has a surface facing up with headroom above it, and reachable when you can step there from the
 * start. That is enough for path-finding, walking the player, and lines of sight, in any scene,
 * with nothing to prepare by hand.
 */

const CELL = 0.15;
const LAYER = 0.1;
const LAYERS = 64;
const STEP_UP = 0.32;
const HEADROOM_FROM = 3; // layers: things lower than this are stepped over
const HEADROOM_TO = 17;
const COMFORT = 0.45;

export interface WorldMapOptions { center: THREE.Vector3; radius?: number; }

const shown = (o: THREE.Object3D | null): boolean => !o || (o.visible && shown(o.parent));

export class WorldMap {
  readonly size: number;
  private readonly x0: number;
  private readonly z0: number;
  private readonly y0: number;
  private solid: Uint32Array;
  private opaque: Uint32Array;
  /** Ground height of each reachable cell, NaN elsewhere. */
  private height: Float32Array;
  /** Distance from each reachable cell to the nearest place you cannot stand. */
  private room: Float32Array;
  /** The same, before anything was put up in the scene. */
  private bare: Float32Array | null = null;
  reachable = 0;

  private constructor(center: THREE.Vector3, radius: number) {
    this.size = Math.ceil((radius * 2) / CELL);
    this.x0 = center.x - radius;
    this.z0 = center.z - radius;
    this.y0 = center.y - 1.5;
    const n = this.size * this.size;
    this.solid = new Uint32Array(n * 2);
    this.opaque = new Uint32Array(n * 2);
    this.height = new Float32Array(n).fill(NaN);
    this.room = new Float32Array(n);
  }

  static async build(root: THREE.Object3D, { center, radius = 26 }: WorldMapOptions): Promise<WorldMap> {
    const map = new WorldMap(center, radius);
    const floors = new Float32Array(map.size * map.size * LAYERS).fill(NaN);
    // Work in short bursts between frames, longer ones where frames are slow anyway.
    let last = performance.now(), burst = 10;
    root.updateWorldMatrix(true, true);
    const meshes: THREE.Mesh[] = [];
    root.traverse((o) => { if ((o as THREE.Mesh).isMesh && shown(o)) meshes.push(o as THREE.Mesh); });
    for (const mesh of meshes) {
      for (const triangles of map.sampleMesh(mesh, floors)) {
        void triangles;
        if (performance.now() - last > burst) {
          const paused = performance.now();
          await new Promise((r) => setTimeout(r));
          last = performance.now();
          burst = Math.min(250, Math.max(10, (last - paused) * 0.6));
        }
      }
    }
    map.flood(floors, center);
    map.measureRoom();
    return map;
  }

  private *sampleMesh(mesh: THREE.Mesh, floors: Float32Array): Generator<number> {
    const position = mesh.geometry.getAttribute('position');
    if (!position) return;
    const index = mesh.geometry.getIndex();
    const count = index ? index.count : position.count;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const seeThrough = materials.every((m: any) => m?.transparent || m?.alphaTest > 0 || m?.opacity < 0.9);
    const instances = (mesh as any).isInstancedMesh ? (mesh as any).count : 1;
    const matrix = new THREE.Matrix4();
    const box = new THREE.Box3();
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    const ab = new THREE.Vector3(), ac = new THREE.Vector3(), normal = new THREE.Vector3();
    const xMax = this.x0 + this.size * CELL, zMax = this.z0 + this.size * CELL, yMax = this.y0 + LAYERS * LAYER;
    for (let i = 0; i < instances; i++) {
      matrix.copy(mesh.matrixWorld);
      if ((mesh as any).isInstancedMesh) {
        const own = new THREE.Matrix4();
        (mesh as any).getMatrixAt(i, own);
        matrix.multiply(own);
      }
      box.copy(mesh.geometry.boundingBox!).applyMatrix4(matrix);
      if (box.max.x < this.x0 || box.min.x > xMax || box.max.z < this.z0 || box.min.z > zMax || box.min.y > yMax || box.max.y < this.y0) continue;
      for (let t = 0; t + 2 < count; t += 3) {
        const [ia, ib, ic] = index ? [index.getX(t), index.getX(t + 1), index.getX(t + 2)] : [t, t + 1, t + 2];
        a.fromBufferAttribute(position as any, ia).applyMatrix4(matrix);
        b.fromBufferAttribute(position as any, ib).applyMatrix4(matrix);
        c.fromBufferAttribute(position as any, ic).applyMatrix4(matrix);
        if (Math.min(a.y, b.y, c.y) > yMax || Math.max(a.y, b.y, c.y) < this.y0) continue;
        if (Math.max(a.x, b.x, c.x) < this.x0 || Math.min(a.x, b.x, c.x) > xMax || Math.max(a.z, b.z, c.z) < this.z0 || Math.min(a.z, b.z, c.z) > zMax) continue;
        ab.subVectors(b, a); ac.subVectors(c, a);
        normal.crossVectors(ab, ac).normalize();
        const flat = Math.abs(normal.y) > 0.7;
        const nu = Math.max(1, Math.ceil(ab.length() / (CELL * 0.6)));
        const nv = Math.max(1, Math.ceil(ac.length() / (CELL * 0.6)));
        for (let u = 0; u <= nu; u++) {
          const fu = u / nu;
          const rows = Math.max(1, Math.ceil(nv * (1 - fu)));
          for (let v = 0; v <= rows; v++) {
            const fv = (v / rows) * (1 - fu);
            this.mark(a.x + ab.x * fu + ac.x * fv, a.y + ab.y * fu + ac.y * fv, a.z + ab.z * fu + ac.z * fv, flat, seeThrough, floors);
          }
        }
        if (t % 3000 === 0) yield t;
      }
      yield i;
    }
  }

  private mark(x: number, y: number, z: number, flat: boolean, seeThrough: boolean, floors: Float32Array) {
    const layer = Math.floor((y - this.y0) / LAYER);
    if (layer < 0 || layer >= LAYERS) return;
    const cell = this.cell(x, z);
    if (cell < 0) return;
    const word = cell * 2 + (layer >> 5), bit = 1 << (layer & 31);
    this.solid[word] |= bit;
    if (!seeThrough) this.opaque[word] |= bit;
    if (flat) {
      const slot = cell * LAYERS + layer;
      if (!(floors[slot] > y)) floors[slot] = y;
    }
  }

  private cell(x: number, z: number): number {
    const cx = Math.floor((x - this.x0) / CELL), cz = Math.floor((z - this.z0) / CELL);
    return cx < 0 || cz < 0 || cx >= this.size || cz >= this.size ? -1 : cz * this.size + cx;
  }

  private headroom(cell: number, floor: number): boolean {
    for (let l = floor + HEADROOM_FROM; l < Math.min(LAYERS, floor + HEADROOM_TO); l++) {
      if (this.solid[cell * 2 + (l >> 5)] & (1 << (l & 31))) return false;
    }
    return true;
  }

  /** Spread out from the start one step at a time; whatever is never reached is not walkable. */
  private flood(floors: Float32Array, start: THREE.Vector3) {
    const standing = (cell: number, near: number): number => {
      let best = NaN;
      const from = Math.max(0, Math.floor((near - STEP_UP - this.y0) / LAYER)), to = Math.min(LAYERS - 1, Math.floor((near + STEP_UP - this.y0) / LAYER));
      for (let l = to; l >= from; l--) {
        const y = floors[cell * LAYERS + l];
        if (!Number.isNaN(y) && Math.abs(y - near) <= STEP_UP && this.headroom(cell, l)) { best = y; break; }
      }
      return best;
    };
    const queue: number[] = [];
    const reach = Math.ceil(1.5 / CELL);
    const sx = Math.floor((start.x - this.x0) / CELL), sz = Math.floor((start.z - this.z0) / CELL);
    search: for (let r = 0; r <= reach; r++) {
      for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        const cell = (sz + dz) * this.size + sx + dx;
        const y = standing(cell, start.y);
        if (!Number.isNaN(y)) { this.height[cell] = y; queue.push(cell); break search; }
      }
    }
    for (let q = 0; q < queue.length; q++) {
      const cell = queue[q], x = cell % this.size, z = (cell / this.size) | 0, y = this.height[cell];
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, nz = z + dz;
        if (nx < 1 || nz < 1 || nx >= this.size - 1 || nz >= this.size - 1) continue;
        const next = nz * this.size + nx;
        if (!Number.isNaN(this.height[next])) continue;
        const h = standing(next, y);
        if (!Number.isNaN(h)) { this.height[next] = h; queue.push(next); }
      }
    }
    this.reachable = queue.length;
  }

  private measureRoom() {
    const n = this.size, room = this.room, d = CELL, dd = CELL * Math.SQRT2;
    for (let i = 0; i < n * n; i++) room[i] = Number.isNaN(this.height[i]) ? 0 : 99;
    const relax = (i: number, x: number, z: number, dx: number, dz: number, cost: number) => {
      const nx = x + dx, nz = z + dz;
      const other = nx < 0 || nz < 0 || nx >= n || nz >= n ? 0 : room[nz * n + nx];
      if (other + cost < room[i]) room[i] = other + cost;
    };
    for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) { const i = z * n + x; if (room[i]) { relax(i, x, z, -1, 0, d); relax(i, x, z, 0, -1, d); relax(i, x, z, -1, -1, dd); relax(i, x, z, 1, -1, dd); } }
    for (let z = n - 1; z >= 0; z--) for (let x = n - 1; x >= 0; x--) { const i = z * n + x; if (room[i]) { relax(i, x, z, 1, 0, d); relax(i, x, z, 0, 1, d); relax(i, x, z, 1, 1, dd); relax(i, x, z, -1, 1, dd); } }
  }

  /** Ground height where a body can stand, or null. */
  groundAt(x: number, z: number): number | null {
    const cell = this.cell(x, z);
    const h = cell < 0 ? NaN : this.height[cell];
    return Number.isNaN(h) ? null : h;
  }

  /** Room around a spot: metres to the nearest place you cannot stand. */
  roomAt(x: number, z: number): number {
    const cell = this.cell(x, z);
    return cell < 0 ? 0 : this.room[cell];
  }

  /** Walls that came later, as lines on the ground: [x, z, x, z] each. */
  setObstacles(lines: number[][]): void {
    this.bare ??= this.room.slice();
    this.room.set(this.bare);
    const reach = Math.ceil(0.9 / CELL);
    for (const [ax, az, bx, bz] of lines) {
      const dx = bx - ax, dz = bz - az, long = dx * dx + dz * dz || 1;
      const from = (v: number, o: number) => Math.max(0, Math.floor((v - o) / CELL) - reach), to = (v: number, o: number) => Math.min(this.size - 1, Math.floor((v - o) / CELL) + reach);
      for (let z = from(Math.min(az, bz), this.z0); z <= to(Math.max(az, bz), this.z0); z++) for (let x = from(Math.min(ax, bx), this.x0); x <= to(Math.max(ax, bx), this.x0); x++) {
        const px = this.x0 + (x + 0.5) * CELL, pz = this.z0 + (z + 0.5) * CELL;
        const t = Math.min(1, Math.max(0, ((px - ax) * dx + (pz - az) * dz) / long));
        const i = z * this.size + x, gap = Math.max(0, Math.hypot(px - ax - dx * t, pz - az - dz * t) - CELL * 0.6);
        if (gap < this.room[i]) this.room[i] = gap;
      }
    }
  }

  /** The closest spot to `point` where a body fits. */
  nearest(point: THREE.Vector3, within = 3, margin = 0.3): THREE.Vector3 | null {
    const cx = Math.floor((point.x - this.x0) / CELL), cz = Math.floor((point.z - this.z0) / CELL);
    let best: THREE.Vector3 | null = null, bestScore = Infinity;
    const r = Math.ceil(within / CELL);
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
      const x = cx + dx, z = cz + dz;
      if (x < 0 || z < 0 || x >= this.size || z >= this.size) continue;
      const i = z * this.size + x;
      if (this.room[i] < margin) continue;
      const wx = this.x0 + (x + 0.5) * CELL, wz = this.z0 + (z + 0.5) * CELL;
      const d = Math.hypot(wx - point.x, wz - point.z);
      if (d > within) continue;
      const score = d + Math.abs(this.height[i] - point.y) * 0.5;
      if (score < bestScore) { bestScore = score; best = new THREE.Vector3(wx, this.height[i], wz); }
    }
    if (best || margin <= 0.16) return best;
    return this.nearest(point, within, 0.15);
  }

  /** Corners to walk through from one spot to another (ending as close as possible), or null. */
  path(from: THREE.Vector3, to: THREE.Vector3, reach = 3): THREE.Vector3[] | null {
    const start = this.nearest(from, 1.5, 0.15), goal = this.nearest(to, reach);
    if (!start || !goal) return null;
    for (const margin of [0.3, 0.15]) {
      const cells = this.search(this.cell(start.x, start.z), this.cell(goal.x, goal.z), margin);
      if (cells) return this.straighten(cells, goal, margin);
    }
    return null;
  }

  private search(start: number, goal: number, margin: number): number[] | null {
    const n = this.size, gx = goal % n, gz = (goal / n) | 0;
    const cost = new Float32Array(n * n).fill(Infinity), from = new Int32Array(n * n).fill(-1), done = new Uint8Array(n * n);
    const heap: Array<[number, number]> = [];
    const push = (item: [number, number]) => {
      let i = heap.push(item) - 1;
      while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; }
    };
    const pop = () => {
      const top = heap[0], end = heap.pop()!;
      if (heap.length) {
        heap[0] = end;
        for (let i = 0; ;) {
          let s = i; const l = 2 * i + 1, r = l + 1;
          if (l < heap.length && heap[l][0] < heap[s][0]) s = l;
          if (r < heap.length && heap[r][0] < heap[s][0]) s = r;
          if (s === i) break;
          [heap[s], heap[i]] = [heap[i], heap[s]]; i = s;
        }
      }
      return top;
    };
    cost[start] = 0;
    push([0, start]);
    while (heap.length) {
      const [, cell] = pop();
      if (done[cell]) continue;
      done[cell] = 1;
      if (cell === goal) {
        const cells = [];
        for (let c = goal; c >= 0; c = from[c]) cells.push(c);
        return cells.reverse();
      }
      const x = cell % n, z = (cell / n) | 0;
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dz) continue;
        const nx = x + dx, nz = z + dz;
        if (nx < 0 || nz < 0 || nx >= n || nz >= n) continue;
        const next = nz * n + nx;
        // The start may be tighter than the margin (someone standing by a table): let it leave.
        if (done[next] || !this.room[next] || (this.room[next] < margin && this.room[next] <= this.room[cell])) continue;
        if (Math.abs(this.height[next] - this.height[cell]) > STEP_UP) continue;
        const tight = Math.max(0, COMFORT - this.room[next]) * 4;
        const total = cost[cell] + Math.hypot(dx, dz) * (1 + tight);
        if (total >= cost[next]) continue;
        cost[next] = total;
        from[next] = cell;
        push([total + Math.hypot(nx - gx, nz - gz), next]);
      }
    }
    return null;
  }

  private straighten(cells: number[], goal: THREE.Vector3, margin: number): THREE.Vector3[] {
    const at = (cell: number) => new THREE.Vector3(this.x0 + (cell % this.size + 0.5) * CELL, this.height[cell], this.z0 + (((cell / this.size) | 0) + 0.5) * CELL);
    const points = cells.map(at);
    const out: THREE.Vector3[] = [];
    for (let i = 0; i < points.length - 1;) {
      let j = Math.min(points.length - 1, i + 80);
      while (j > i + 1 && !this.walkable(points[i], points[j], Math.min(margin, this.roomAt(points[i].x, points[i].z)))) j--;
      out.push(points[j]);
      i = j;
    }
    if (!out.length) out.push(goal.clone());
    return out;
  }

  /** Can a body walk the straight line between two spots? */
  walkable(a: THREE.Vector3, b: THREE.Vector3, margin = 0.2): boolean {
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / (CELL * 0.5)));
    let height = this.groundAt(a.x, a.z);
    for (let i = 1; i <= steps; i++) {
      const x = a.x + ((b.x - a.x) * i) / steps, z = a.z + ((b.z - a.z) * i) / steps;
      const h = this.groundAt(x, z);
      if (h == null || this.roomAt(x, z) < margin - 1e-6 || (height != null && Math.abs(h - height) > STEP_UP)) return false;
      height = h;
    }
    return true;
  }

  /** Move a walking body, sliding along whatever is in the way. Changes `position`. */
  slide(position: THREE.Vector3, dx: number, dz: number, radius = 0.2): void {
    const fits = (x: number, z: number) => {
      const h = this.groundAt(x, z);
      if (h == null || Math.abs(h - position.y) > STEP_UP + 0.1) return false;
      const room = this.roomAt(x, z);
      return room >= radius || room > this.roomAt(position.x, position.z);
    };
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / (CELL * 0.7)));
    for (let i = 0; i < steps; i++) {
      const x = position.x + dx / steps, z = position.z + dz / steps;
      if (fits(x, z)) { position.x = x; position.z = z; }
      else if (fits(x, position.z)) position.x = x;
      else if (fits(position.x, z)) position.z = z;
      else return;
      position.y = this.groundAt(position.x, position.z) ?? position.y;
    }
  }

  /** Is anything opaque between two points? The last `ignore` metres belong to the thing itself. */
  sees(eye: THREE.Vector3, target: THREE.Vector3, ignore = 0.35): boolean {
    const distance = eye.distanceTo(target);
    const end = distance - ignore, step = 0.06;
    for (let d = 0.35; d < end; d += step) {
      const t = d / distance;
      const cell = this.cell(eye.x + (target.x - eye.x) * t, eye.z + (target.z - eye.z) * t);
      const layer = Math.floor((eye.y + (target.y - eye.y) * t - this.y0) / LAYER);
      if (cell < 0 || layer < 0 || layer >= LAYERS) continue;
      if (this.opaque[cell * 2 + (layer >> 5)] & (1 << (layer & 31))) return false;
    }
    return true;
  }

  /** How far a camera can back away from `from` toward `to` before it would pass a wall or a ceiling. */
  clearance(from: THREE.Vector3, to: THREE.Vector3): number {
    const distance = from.distanceTo(to);
    // Tables and chairs right next to the subject are not worth crowding it for.
    for (let d = 1.4; d < distance; d += 0.06) {
      const t = d / distance;
      const cell = this.cell(from.x + (to.x - from.x) * t, from.z + (to.z - from.z) * t);
      const layer = Math.floor((from.y + (to.y - from.y) * t - this.y0) / LAYER);
      if (cell < 0 || layer < 0 || layer >= LAYERS) continue;
      if (this.opaque[cell * 2 + (layer >> 5)] & (1 << (layer & 31))) return Math.max(1.2, d - 0.3);
    }
    return distance;
  }

  /** Is there a roof overhead? */
  covered(point: THREE.Vector3): boolean {
    const cell = this.cell(point.x, point.z);
    if (cell < 0) return false;
    for (let l = Math.floor((point.y + 2 - this.y0) / LAYER); l < LAYERS; l++) if (this.opaque[cell * 2 + (l >> 5)] & (1 << (l & 31))) return true;
    return false;
  }
}
