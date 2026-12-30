import * as THREE from 'three';
import type { Thing } from '../agent-sight.js';
import type { WorldMap } from '../world-map.js';

/** Where a new screen goes: beside whoever it is for, with its front to them and to the user. */

export interface Place { position: [number, number, number]; yaw: number; width: number; scene: string; desk?: boolean; 
  /** On a display of the scene's own: `position` is the middle of the picture. It may lean back, and its glass may be higher than the picture. */
  mount?: boolean; tilt?: number; height?: number; on?: string;
}

export const FLOOR_WIDTH = 1.4;
const DESK_WIDTH = 0.62;
/** From the floor (or the table) to the middle of the picture. */
export const centreHeight = (p: Pick<Place, 'width' | 'desk' | 'mount'>, aspect = 9 / 16): number =>
  p.mount ? 0 : p.desk ? 0.1 + (p.width * aspect) / 2 : Math.max(1.35, 0.5 + (p.width * aspect) / 2);

export interface Around {
  map: WorldMap | null;
  /** The agent it belongs to, when there is one. */
  agent: { position: THREE.Vector3; yaw: number; seated: boolean } | null;
  /** Where the user looks from, and what at. */
  eye: THREE.Vector3;
  target: THREE.Vector3;
  things: Thing[];
  taken: Place[];
  scene: string;
}

const flat = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z);
const towards = (from: { x: number; z: number }, to: { x: number; z: number }) => Math.atan2(to.x - from.x, to.z - from.z);
const apart = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

export function findPlace(a: Around): Place {
  return (a.agent?.seated && (onMonitor(a) ?? onTable(a))) || onFloor(a);
}

/** The picture on a display that is part of the scene. */
export function onDisplay({ name, screen }: Thing, scene: string): Place {
  const { position, yaw, width, tilt = 0, height = 0 } = screen!;
  return { position: [...position], yaw, width, scene, desk: true, mount: true, tilt, height, on: name };
}

export const holds = (p: Place, { screen }: Thing): boolean =>
  Boolean(p.mount && screen && Math.hypot(p.position[0] - screen.position[0], p.position[1] - screen.position[1], p.position[2] - screen.position[2]) < 0.05);

const FILLER = new Set(['the', 'a', 'an', 'my', 'your', 'his', 'her', 'that', 'this', 'one', 'on', 'screen', 'display', 'computer', 'own', 'desk', 'with', 'front', 'of', 'in', 'you', 'me']);
const words = (text: string) => text.toLowerCase().replace(/'s\b/g, '').split(/[^a-z0-9]+/).filter(Boolean);

/** The display someone means by a few words, such as "the laptop's display". The nearest one when several fit. */
export function findDisplay(things: Thing[], asked: string, near: { x: number; z: number }): Thing | null {
  const all = things.filter((t) => t.screen).sort((a, b) => flat(at(a), near) - flat(at(b), near));
  const exact = all.find((t) => t.id === asked.trim().toLowerCase());
  if (exact) return exact;
  const want = words(asked).filter((w) => !FILLER.has(w));
  // "The screen in front of you": whichever is closest.
  if (!want.length) return all[0] ?? null;
  return all.find((t) => { const has = new Set([...words(t.name), ...words(t.id)]); return want.every((w) => has.has(w)); }) ?? null;
}

/** What an agent may ask for when it moves a screen. Metres and degrees, as seen by whoever moves it. */
export interface MoveOrder { right?: number; up?: number; away?: number; width?: number; turn?: number; tilt?: number; }

const amount = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);

/**
 * A place shifted, turned and sized. `from` is where the one who moves it stands: right, up and away are
 * theirs. Lifting it, or tilting it, takes it off its stand: then it floats, and its middle is what moves.
 */
export function shifted(p: Place, order: MoveOrder, from: { x: number; z: number }, aspect = 9 / 16): Place {
  const right = amount(order.right), up = amount(order.up), away = amount(order.away), turn = amount(order.turn), tilt = amount(order.tilt);
  const width = amount(order.width) ? THREE.MathUtils.clamp(amount(order.width), 0.15, 4) : p.width;
  const look = towards(from, { x: p.position[0], z: p.position[2] });
  const x = p.position[0] + Math.sin(look) * away - Math.cos(look) * right, z = p.position[2] + Math.cos(look) * away + Math.sin(look) * right;
  const yaw = p.yaw + THREE.MathUtils.degToRad(turn);
  const floats = p.mount || Boolean(up || tilt);
  if (!floats) return { position: [x, p.position[1], z], yaw, width, scene: p.scene, desk: p.desk };
  const same = !right && !up && !away && !turn && !tilt && width === p.width;
  return {
    position: [x, p.position[1] + (p.mount ? 0 : centreHeight({ ...p, width }, aspect)) + up, z], yaw, width, scene: p.scene, desk: true, mount: true,
    tilt: THREE.MathUtils.clamp((p.tilt ?? 0) + THREE.MathUtils.degToRad(tilt), -1.5, 1.5), height: same ? p.height ?? 0 : 0, ...(same && p.on ? { on: p.on } : {}),
  };
}

/** Sitting in front of a monitor that is part of the scene: on that. */
function onMonitor({ agent, things, taken, scene }: Around): Place | null {
  if (!agent) return null;
  let best: Place | null = null, nearest = 1.6;
  for (const thing of things) {
    const { screen } = thing;
    if (!screen) continue;
    const [x, , z] = screen.position, away = flat({ x, z }, agent.position);
    if (away >= nearest || apart(towards(agent.position, { x, z }), agent.yaw) > 0.8 || apart(towards({ x, z }, agent.position), screen.yaw) > 0.9) continue;
    if (taken.some((p) => holds(p, thing))) continue;
    nearest = away;
    best = onDisplay(thing, scene);
  }
  return best;
}

/** Sitting at a table: on it, straight across from the seat. */
function onTable({ agent, things, taken, scene }: Around): Place | null {
  if (!agent) return null;
  const tables = things.filter((t) => /table|desk|counter/.test(`${t.kind} ${t.name}`) && !t.seat && t.size[1] > 0.5 && t.size[1] < 1.15);
  for (const t of tables.sort((x, y) => flat(at(x), agent.position) - flat(at(y), agent.position))) {
    const middle = at(t), way = towards(agent.position, middle), away = flat(middle, agent.position);
    if (away > 1.5 || apart(way, agent.yaw) > 1) continue;
    const spot = { x: agent.position.x + Math.sin(way) * Math.max(0.75, away + 0.05), z: agent.position.z + Math.cos(way) * Math.max(0.75, away + 0.05) };
    if (Math.abs(spot.x - middle.x) > t.size[0] / 2 - 0.1 || Math.abs(spot.z - middle.z) > t.size[2] / 2 - 0.1) continue;
    if (taken.some((p) => flat({ x: p.position[0], z: p.position[2] }, spot) < 0.7)) continue;
    return { position: [spot.x, t.position[1] + t.size[1], spot.z], yaw: way + Math.PI, width: DESK_WIDTH, scene, desk: true };
  }
  return null;
}

const at = (t: Thing) => ({ x: t.position[0], z: t.position[2] });

/** How far a point is from the line between two others. */
function besideLine(p: { x: number; z: number }, a: { x: number; z: number }, b: { x: number; z: number }): number {
  const dx = b.x - a.x, dz = b.z - a.z, t = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(p.x - a.x - dx * t, p.z - a.z - dz * t);
}

function onFloor(a: Around): Place {
  const { map, agent, eye, target, taken, things, scene } = a;
  const centre = agent?.position ?? target;
  const heading = agent?.yaw ?? towards(eye, target);
  let best: Place | null = null, bestScore = -Infinity;
  for (const width of [FLOOR_WIDTH, 1]) {
    for (const reach of agent ? [1.6, 2, 2.5] : [0, 0.6, 1.2]) {
      for (let i = 0; i < 24; i++) {
        const turn = (i / 24) * Math.PI * 2;
        const x = centre.x + Math.sin(turn) * reach, z = centre.z + Math.cos(turn) * reach;
        const y = map ? map.groundAt(x, z) : centre.y;
        if (y == null || Math.abs(y - centre.y) > 0.6) continue;
        const here = { x, z };
        // Its front goes halfway between the two who look at it.
        const toUser = towards(here, eye), toAgent = agent ? towards(here, centre) : toUser;
        const yaw = Math.atan2(Math.sin(toUser) + Math.sin(toAgent), Math.cos(toUser) + Math.cos(toAgent));
        const seenByAgent = Math.cos(apart(yaw, toAgent)), seenByUser = Math.cos(apart(yaw, toUser));
        if (agent && seenByAgent < 0.35) continue;
        if (flat(here, eye) < 1.1) continue;
        if (taken.some((p) => !p.desk && flat({ x: p.position[0], z: p.position[2] }, here) < (p.width + width) / 2 + 0.15)) continue;
        if (map && !fits(map, x, y, z, yaw, width)) continue;
        if (things.some((t) => t.seat && flat(at(t), here) < 0.7)) continue;
        const middle = new THREE.Vector3(x, y + 1.35, z);
        if (map && agent && !map.sees(centre.clone().setY(centre.y + 1.5), middle, 0.3)) continue;
        const inUsersView = !map || flat(here, eye) > 20 || map.sees(eye, middle, 0.3);
        // Beside what the agent looks at, not right in front of its face or behind its back.
        const off = agent ? apart(turn, heading) : 0;
        const between = agent ? Math.max(0, 1 - apart(turn, towards(centre, eye)) / 0.5) : 0;
        // Nor where the agent itself stands in the user's way.
        const hidden = agent ? Math.max(0, 1 - besideLine(centre, eye, here) / 0.75) : 0;
        const score = seenByUser * 2 + seenByAgent + (inUsersView ? 1.5 : 0) - Math.abs(off - 0.9) * 0.35 - reach * 0.25 - between * 1.5 - hidden * 2.5 + (width === FLOOR_WIDTH ? 0.6 : 0);
        if (score > bestScore) { bestScore = score; best = { position: [x, y, z], yaw, width, scene }; }
      }
    }
  }
  if (best) return best;
  const x = centre.x + Math.sin(heading + 0.9) * 1.4, z = centre.z + Math.cos(heading + 0.9) * 1.4;
  return { position: [x, map?.groundAt(x, z) ?? centre.y, z], yaw: towards({ x, z }, agent ? centre : eye), width: 1, scene };
}

/** Level ground with nothing in the way, all along the screen and where someone stands to look at it. */
function fits(map: WorldMap, x: number, y: number, z: number, yaw: number, width: number): boolean {
  for (const s of [-0.5, -0.25, 0, 0.25, 0.5]) {
    const px = x + Math.cos(yaw) * width * s, pz = z - Math.sin(yaw) * width * s;
    const ground = map.groundAt(px, pz);
    if (ground == null || Math.abs(ground - y) > 0.12 || map.roomAt(px, pz) < 0.12) return false;
  }
  return map.roomAt(x + Math.sin(yaw) * 0.9, z + Math.cos(yaw) * 0.9) >= 0.2;
}
