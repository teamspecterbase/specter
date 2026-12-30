import * as THREE from 'three';
import { distanceTo, type AgentSight, type Thing } from './agent-sight.js';
import type { WorldMap } from './world-map.js';

/**
 * Carries out "go there", "sit on that", "do this over here" for one agent, whoever asked:
 * the user clicking in the viewport, or the agent itself deciding to.
 */

export interface OrderResult { ok: boolean; detail: string; }
export interface OrderBody {
  getGroup(): THREE.Group | null;
  walkAlong(route: THREE.Vector3[], speed?: string, onArrive?: () => void): void;
  isWalking(): boolean;
  moveTo(position: THREE.Vector3): void;
  faceToward(target: THREE.Vector3): void;
  sit(seat: { position: THREE.Vector3; yaw: number; height: number } | null): void;
  isSitting(): boolean;
  performMotion(prompt: string, seconds: number, travels?: boolean): boolean;
  setGazeTarget(target: THREE.Vector3 | null, weight?: number): void;
  halt?(): void;
  stopMotion(): void;
}

interface Active { onArrive: () => void; finish: (r: OrderResult) => void; goal: THREE.Vector3; started: boolean; }

export class AgentOrders {
  private active: Active | null = null;
  private seat: Thing | null = null;
  /** What the user recently told the agent to do by clicking, so its mind knows why it moved. */
  private log: Array<{ what: string; at: number; result: string }> = [];
  route: THREE.Vector3[] = [];
  onRoute: ((route: THREE.Vector3[] | null) => void) | null = null;

  constructor(private body: OrderBody, private sight: AgentSight, private map: () => WorldMap | null) { }

  get seatName(): string | null { return this.body.isSitting() ? (this.seat ? `the ${this.seat.name}` : 'a seat') : null; }

  get seatThing(): Thing | null { return this.body.isSitting() ? this.seat : null; }

  /** Note something the user directed, and keep its outcome. */
  async directed(what: string, order: Promise<OrderResult>): Promise<OrderResult> {
    const note = { what, at: Date.now(), result: 'in progress' };
    this.log.push(note);
    if (this.log.length > 5) this.log.shift();
    const result = await order;
    note.result = result.ok ? 'done' : result.detail;
    return result;
  }

  recentDirections(now = Date.now()) {
    return this.log.filter((n) => now - n.at < 180_000).map((n) => ({ order: n.what, secondsAgo: Math.round((now - n.at) / 1000), result: n.result }));
  }

  /** Walk to a spot, or as near to it as a person can stand. */
  walkTo(point: THREE.Vector3, speed: 'walk' | 'fast' = 'walk', reach = 3): Promise<OrderResult> {
    this.interrupt('changed course');
    const group = this.body.getGroup();
    if (!group) return Promise.resolve({ ok: false, detail: 'there is no body in the scene' });
    const map = this.map();
    let route: THREE.Vector3[] | null = [point.clone()];
    if (map) {
      route = map.path(group.position, point, reach);
      if (!route) return Promise.resolve({ ok: false, detail: 'there is no way to walk there' });
    } else route[0].y = group.position.y;
    const goal = route[route.length - 1];
    if (Math.hypot(goal.x - group.position.x, goal.z - group.position.z) < 0.12 && !this.body.isSitting()) return Promise.resolve({ ok: true, detail: 'already there' });
    this.route = route;
    this.onRoute?.(route);
    return new Promise((finish) => {
      const active: Active = {
        goal, started: false, finish,
        onArrive: () => { if (this.active === active) { this.active = null; this.onRoute?.(null); finish({ ok: true, detail: `arrived ${this.sight.describeSpot(goal)}` }); } },
      };
      this.active = active;
      this.seat = null;
      this.body.walkAlong(route!, speed, active.onArrive);
    });
  }

  /** Go up to a thing and face it. */
  async approach(thing: Thing, speed: 'walk' | 'fast' = 'walk'): Promise<OrderResult> {
    const group = this.body.getGroup();
    if (!group) return { ok: false, detail: 'there is no body in the scene' };
    const centre = new THREE.Vector3(...thing.position);
    if (thing.front != null) {
      const out = new THREE.Vector3(Math.sin(thing.front), 0, Math.cos(thing.front)), along = new THREE.Vector3(out.z, 0, -out.x);
      const off = group.position.clone().sub(centre).setY(0), away = off.length();
      if (away > 2.1 || off.dot(out) < away * 0.45 || this.body.isSitting()) {
        // A little to one side, so that others can see it too.
        const spot = centre.clone().addScaledVector(out, 1.15).addScaledVector(along, off.dot(along) < 0 ? -0.45 : 0.45);
        const result = await this.walkTo(spot, speed, 1.4);
        if (!result.ok) return result;
      }
    } else if (distanceTo(thing, group.position) > 0.75 || this.body.isSitting()) {
      const half = Math.max(thing.size[0], thing.size[2]) / 2;
      const result = await this.walkTo(this.edge(thing, group.position), speed, half + 2.2);
      if (!result.ok) return result;
      if (distanceTo(thing, group.position) > 2.4) return { ok: false, detail: `could only get within ${distanceTo(thing, group.position).toFixed(1)} m of the ${thing.name}` };
    }
    this.body.faceToward(centre);
    return { ok: true, detail: `standing at the ${thing.name}` };
  }

  async sitOn(thing: Thing): Promise<OrderResult> {
    if (!thing.seat) return { ok: false, detail: `the ${thing.name} is not something to sit on` };
    const { yaw } = thing.seat;
    const forward = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    const centre = new THREE.Vector3(...thing.position);
    const result = await this.walkTo(centre.clone().addScaledVector(forward, 0.55), 'walk', 1.6);
    if (!result.ok) return result;
    this.takeSeat(thing);
    return { ok: true, detail: `sitting on the ${thing.name}` };
  }

  /** Sit down right where the seat is, without walking to it first. */
  takeSeat(thing: Thing): void {
    if (!thing.seat) return;
    const { yaw, height } = thing.seat;
    const position = new THREE.Vector3(...thing.position).add(new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw)).multiplyScalar(0.04));
    this.body.sit({ position, yaw, height });
    this.seat = thing;
  }

  stand(): OrderResult {
    if (!this.body.isSitting()) return { ok: true, detail: 'already standing' };
    const seat = this.seat;
    this.body.sit(null);
    this.seat = null;
    const group = this.body.getGroup();
    if (group && seat?.seat) {
      const front = new THREE.Vector3(...seat.position).add(new THREE.Vector3(Math.sin(seat.seat.yaw), 0, Math.cos(seat.seat.yaw)).multiplyScalar(0.5));
      void this.walkTo(front, 'walk', 1.6);
    }
    return { ok: true, detail: 'standing up' };
  }

  /** Go to a thing, face it, and do something described in words. */
  async interact(thing: Thing, motion: string, seconds = 2.5): Promise<OrderResult> {
    const there = await this.approach(thing);
    if (!there.ok) return there;
    await new Promise((r) => setTimeout(r, 450)); // finish turning first
    if (!this.body.performMotion(motion, seconds)) return { ok: true, detail: `${there.detail}, but the body can only play preset gestures right now` };
    await new Promise((r) => setTimeout(r, seconds * 1000));
    return { ok: true, detail: `at the ${thing.name}: did "${motion}"` };
  }

  stop(): void {
    this.interrupt('told to stop');
    const group = this.body.getGroup();
    if (group && this.body.isWalking()) { if (this.body.halt) this.body.halt(); else this.body.moveTo(group.position.clone()); }
    this.body.stopMotion();
  }

  /** Once per frame: notice a walk that something else cut short. */
  update(): void {
    if (!this.active) return;
    if (this.body.isWalking()) this.active.started = true;
    else if (this.active.started) this.interrupt('stopped on the way');
  }

  private interrupt(detail: string): void {
    const was = this.active;
    this.active = null;
    if (was) { this.onRoute?.(null); was.finish({ ok: false, detail }); }
  }

  /** The point just outside a thing on the side facing `from`, as a first guess of where to stand. */
  private edge(thing: Thing, from: THREE.Vector3): THREE.Vector3 {
    const [x, y, z] = thing.position;
    const dx = from.x - x, dz = from.z - z, away = Math.hypot(dx, dz) || 1;
    const reach = Math.min(thing.size[0] / 2 / Math.max(1e-6, Math.abs(dx / away)), thing.size[2] / 2 / Math.max(1e-6, Math.abs(dz / away)));
    const out = Math.min(reach, Math.hypot(thing.size[0], thing.size[2]) / 2) + 0.4;
    return new THREE.Vector3(x + (dx / away) * out, y, z + (dz / away) * out);
  }
}
