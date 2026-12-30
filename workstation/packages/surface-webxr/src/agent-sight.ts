import * as THREE from 'three';
import type { WorldMap } from './world-map.js';

/**
 * What an agent can perceive from where it stands: the named things in view, how far and which
 * way they are, where the user is, and a picture through its own eyes.
 */

export interface Thing {
  id: string;
  name: string;
  kind: string;
  /** Centre of the footprint, at the base. */
  position: [number, number, number];
  size: [number, number, number];
  seat?: { height: number; yaw: number };
  on?: string[];
  /** A display that belongs to the scene: the middle of its glass, how wide and high it is, which way it faces and how far it leans back. */
  screen?: { position: [number, number, number]; width: number; yaw: number; height?: number; tilt?: number };
  /** Things with a front (a screen) are gone up to on that side: the way it faces. */
  front?: number;
}

/** Things drawn for the user (rings, markers, spinners) live on this layer; agents do not see it. */
// Not 1 or 2: three.js uses those to tell the two eyes of a headset apart.
export const OVERLAY_LAYER = 5;

const EYE_HEIGHT = 1.6;
const VIEW_HALF_ANGLE = THREE.MathUtils.degToRad(65);
const VIEW_RANGE = 16;
const MAX_AHEAD = 14;
const PER_NAME = 3;

const round = (n: number) => Math.round(n * 10) / 10;

/** Which way something is, in words, from an angle to the left (+) or right (-) of straight ahead. */
export function side(angle: number): string {
  const d = THREE.MathUtils.radToDeg(Math.atan2(Math.sin(angle), Math.cos(angle)));
  const a = Math.abs(d), where = d > 0 ? 'left' : 'right';
  if (a < 15) return 'straight ahead';
  if (a < 55) return `ahead ${where}`;
  if (a < 115) return where;
  if (a < 155) return `behind ${where}`;
  return 'behind';
}

function inside(polygon: number[][], x: number, z: number): boolean {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, zi] = polygon[i], [xj, zj] = polygon[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) hit = !hit;
  }
  return hit;
}

export interface SightWorld {
  things: () => Thing[];
  areas: () => Array<{ name: string; polygon: number[][] }>;
  setting: () => string;
  map: () => WorldMap | null;
  /** Where the agent's feet are, which way it faces, and what it is sitting on. */
  body: () => { position: THREE.Vector3; yaw: number; seat: string | null } | null;
  user: () => { position: THREE.Vector3; present: boolean };
}

export class AgentSight {
  constructor(private world: SightWorld) { }

  placeOf(p: THREE.Vector3): string {
    const area = this.world.areas().find((a) => inside(a.polygon, p.x, p.z));
    if (area) return area.name;
    return this.world.map()?.covered(p) ? 'under a roof' : 'outside, in the open';
  }

  /** Find a thing by id, by name, or by the words someone would use for it. Nearest wins. */
  find(query: string, from?: THREE.Vector3): Thing | null {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return null;
    const things = this.world.things();
    const exact = things.find((t) => t.id.toLowerCase() === q);
    if (exact) return exact;
    const words = q.replace(/\b(the|a|an|that|this|my|your|to|at|on|near|nearest|closest)\b/g, ' ').split(/[^a-z0-9]+/).filter(Boolean);
    if (!words.length) return null;
    const origin = from ?? this.world.body()?.position ?? new THREE.Vector3();
    let best: Thing | null = null, bestScore = 0;
    for (const thing of things) {
      const text = `${thing.name} ${thing.id} ${thing.kind}`.toLowerCase();
      const matched = words.filter((w) => text.includes(w.replace(/s$/, ''))).length / words.length;
      if (matched < 0.5) continue;
      // "Laptop" is the laptop before it is the desk with the laptop.
      const own = thing.name.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && w !== 'the' && w !== 'with');
      const score = matched * 10 + Math.min(1, words.length / Math.max(1, own.length)) * 2 + 1 / (1 + distanceTo(thing, origin));
      if (score > bestScore) { bestScore = score; best = thing; }
    }
    return best;
  }

  /** The smallest known thing whose space contains a point. */
  thingAt(point: THREE.Vector3, slack = 0.12): Thing | null {
    let best: Thing | null = null, volume = Infinity;
    for (const t of this.world.things()) {
      const [x, y, z] = t.position, [w, h, d] = t.size;
      if (Math.abs(point.x - x) > w / 2 + slack || Math.abs(point.z - z) > d / 2 + slack || point.y < y - slack || point.y > y + h + slack) continue;
      // Standing on the floor under a table is not touching the table.
      if (point.y < y + 0.06 && h > 0.3) continue;
      const v = w * h * d;
      if (v < volume) { volume = v; best = t; }
    }
    return best;
  }

  /** A spot on the ground, in words. */
  describeSpot(point: THREE.Vector3): string {
    let near: Thing | null = null, d = 3;
    for (const t of this.world.things()) { const away = distanceTo(t, point); if (away < d) { d = away; near = t; } }
    return near ? `next to the ${near.name}` : this.placeOf(point);
  }

  /**
   * Everything in view, nearest first, in the shape the agent's mind reads. With `exact`, also how far
   * off the middle each thing is, so the agent can aim: what it sees through a zoom is narrower.
   */
  look(turned = 0, exact: { eye: THREE.Vector3; pitch: number; half: number } | null = null): Record<string, unknown> | null {
    const body = this.world.body();
    if (!body) return null;
    const map = this.world.map();
    const yaw = body.yaw + turned;
    const eye = exact?.eye.clone() ?? body.position.clone().add(new THREE.Vector3(0, body.seat ? 1.15 : EYE_HEIGHT, 0));
    const half = exact ? Math.min(VIEW_HALF_ANGLE, exact.half) : VIEW_HALF_ANGLE;
    const seen: Array<{ t: Thing; meters: number; angle: number }> = [], close: typeof seen = [];
    for (const t of this.world.things()) {
      const meters = distanceTo(t, body.position);
      if (meters > VIEW_RANGE) continue;
      const angle = Math.atan2(t.position[0] - eye.x, t.position[2] - eye.z) - yaw;
      const relative = Math.atan2(Math.sin(angle), Math.cos(angle));
      // Something wide is in view when any of it is.
      const reach = exact ? Math.atan2(Math.max(t.size[0], t.size[2]) / 2, Math.max(0.3, Math.hypot(t.position[0] - eye.x, t.position[2] - eye.z))) : 0;
      if (Math.abs(relative) <= half + reach && this.visible(eye, t, map)) seen.push({ t, meters, angle: relative });
      else if (meters < 1.6) close.push({ t, meters, angle: relative });
    }
    seen.sort((a, b) => a.meters - b.meters);
    close.sort((a, b) => a.meters - b.meters);
    const count = new Map<string, number>(), ahead: unknown[] = [], more = new Map<string, number>();
    for (const s of seen) {
      const n = (count.get(s.t.name) ?? 0) + 1;
      count.set(s.t.name, n);
      if (n > PER_NAME || ahead.length >= MAX_AHEAD) more.set(s.t.name, (more.get(s.t.name) ?? 0) + 1);
      else ahead.push(exact ? { ...entry(s), ...offset(s.t, eye, s.angle, exact.pitch) } : entry(s));
    }
    const user = this.world.user();
    const toUser = user.position.clone().sub(eye);
    const userAngle = Math.atan2(toUser.x, toUser.z) - yaw;
    const relativeUser = Math.atan2(Math.sin(userAngle), Math.cos(userAngle));
    return {
      setting: this.world.setting() || undefined,
      you: { place: this.placeOf(body.position), posture: body.seat ? `sitting on ${body.seat}` : 'standing' },
      inView: ahead,
      ...(more.size ? { alsoInView: [...more].map(([name, n]) => `${n} more ${name}${n > 1 ? 's' : ''}`) } : {}),
      ...(close.length ? { withinReach: close.slice(0, 4).map(entry) } : {}),
      user: user.present
        ? { here: true, meters: round(Math.hypot(toUser.x, toUser.z)), side: side(relativeUser), inView: Math.abs(relativeUser) < VIEW_HALF_ANGLE && (map?.sees(eye, user.position) ?? true) }
        : { here: false, note: 'watching the scene from a camera, not standing in it' },
    };
  }

  private visible(eye: THREE.Vector3, t: Thing, map: WorldMap | null): boolean {
    if (!map) return true;
    const [x, y, z] = t.position, ignore = Math.max(0.35, Math.hypot(t.size[0], t.size[2]) / 2);
    return [0.85, 0.5].some((f) => map.sees(eye, new THREE.Vector3(x, y + t.size[1] * f, z), ignore));
  }
}

function entry({ t, meters, angle }: { t: Thing; meters: number; angle: number }) {
  return { id: t.id, name: t.name, meters: round(meters), side: side(angle), ...(t.on ? { on: t.on } : {}), ...(t.seat ? { canSit: true } : {}), ...(t.screen ? { canShow: true } : {}) };
}

/** Degrees from the middle of the view to the middle of a thing: right and up are positive. */
function offset(t: Thing, eye: THREE.Vector3, angle: number, pitch: number): { right: number; up: number } {
  const [x, y, z] = t.screen?.position ?? [t.position[0], t.position[1] + t.size[1] / 2, t.position[2]];
  const up = Math.atan2(y - eye.y, Math.hypot(x - eye.x, z - eye.z)) - pitch;
  return { right: -Math.round(THREE.MathUtils.radToDeg(angle)) || 0, up: Math.round(THREE.MathUtils.radToDeg(up)) || 0 };
}

/** From a point to the edge of a thing's footprint. */
export function distanceTo(t: Thing, p: THREE.Vector3): number {
  const dx = Math.max(0, Math.abs(p.x - t.position[0]) - t.size[0] / 2), dz = Math.max(0, Math.abs(p.z - t.position[2]) - t.size[2] / 2);
  return Math.hypot(dx, dz);
}

const pictureCanvas = typeof document === 'undefined' ? null : document.createElement('canvas');

/**
 * A picture through the agent's eyes. The scene is drawn once from the head and copied out, then
 * drawn again from the user's camera before the browser shows anything, so the screen never flickers.
 */
export function pictureThroughEyes(options: {
  renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera;
  eye: THREE.Vector3; yaw: number; pitch?: number; zoom?: number; hide: Array<THREE.Object3D | null | undefined>;
}): string | null {
  const { renderer, scene, camera, eye, yaw, pitch = -0.12, zoom = 1, hide } = options;
  if (!pictureCanvas || renderer.xr.isPresenting) return null;
  const source = renderer.domElement;
  if (!source.width || !source.height) return null;
  const own = new THREE.PerspectiveCamera(70, source.width / source.height, 0.08, 200);
  // Keep a wide human view whatever shape the window is.
  if (own.aspect < 1.5) own.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(35)) * (1.5 / own.aspect)));
  if (zoom > 1) own.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(own.fov / 2)) / zoom));
  own.updateProjectionMatrix();
  own.position.copy(eye);
  own.lookAt(eye.x + Math.sin(yaw) * Math.cos(pitch), eye.y + Math.sin(pitch), eye.z + Math.cos(yaw) * Math.cos(pitch));
  own.updateMatrixWorld(true);
  const hidden = hide.filter((o): o is THREE.Object3D => Boolean(o?.visible));
  try {
    for (const o of hidden) o.visible = false;
    renderer.render(scene, own);
    const cropH = Math.min(source.height, Math.round((source.width * 9) / 16)), cropY = Math.round((source.height - cropH) / 2);
    pictureCanvas.width = 768;
    pictureCanvas.height = Math.round((768 * cropH) / source.width);
    pictureCanvas.getContext('2d')!.drawImage(source, 0, cropY, source.width, cropH, 0, 0, pictureCanvas.width, pictureCanvas.height);
    return pictureCanvas.toDataURL('image/jpeg', 0.72);
  } finally {
    for (const o of hidden) o.visible = true;
    renderer.render(scene, camera);
  }
}
