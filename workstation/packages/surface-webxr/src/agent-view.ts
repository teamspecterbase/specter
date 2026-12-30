import * as THREE from 'three';

/**
 * Which way an agent looks, apart from which way its body stands: a direction, a thing it keeps
 * its eyes on, and how close it looks. It stays like that until the agent looks elsewhere or moves.
 */

export interface View { yaw: number; pitch: number; zoom: number; }

/** What the agent asks for. `turn` is in degrees to the right and `tilt` in degrees up, from where it looks now. */
export interface LookOrder { turn?: number; tilt?: number; zoom?: number; }

/** Straight ahead, slightly down, as people stand. */
export const REST_PITCH = -0.12;
export const MAX_ZOOM = 8;
const MAX_PITCH = THREE.MathUtils.degToRad(85);
/** Half of what a picture shows sideways at zoom 1 (70 degrees high, 16 by 9). */
const HALF_WIDE = Math.atan(Math.tan(THREE.MathUtils.degToRad(35)) * (16 / 9));
const KEEPS_FOR = 180_000;
const STAYS_WITHIN = 0.6;

export const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const number = (v: unknown): number | null => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/** Yaw and pitch from an eye to a point. */
export function toward(eye: THREE.Vector3, point: THREE.Vector3): { yaw: number; pitch: number } {
  const x = point.x - eye.x, y = point.y - eye.y, z = point.z - eye.z;
  return { yaw: Math.atan2(x, z), pitch: Math.atan2(y, Math.hypot(x, z)) };
}

/** Half the angle that fits in the picture sideways. */
export const halfWide = (zoom: number): number => Math.atan(Math.tan(HALF_WIDE) / zoom);

/** Turn, tilt and zoom from a view. */
export function adjusted(from: View, order: LookOrder, keepZoom: boolean): View {
  const turn = number(order.turn) ?? 0, tilt = number(order.tilt) ?? 0, zoom = number(order.zoom);
  return {
    yaw: wrap(from.yaw - THREE.MathUtils.degToRad(turn)),
    pitch: THREE.MathUtils.clamp(from.pitch + THREE.MathUtils.degToRad(tilt), -MAX_PITCH, MAX_PITCH),
    zoom: THREE.MathUtils.clamp(zoom ?? (keepZoom ? from.zoom : 1), 1, MAX_ZOOM),
  };
}

export class AgentView {
  private held: { view: View; from: THREE.Vector3; at: number; name: string; point: (() => THREE.Vector3 | null) | null; off: { yaw: number; pitch: number } } | null = null;

  constructor(private body: () => { position: THREE.Vector3; yaw: number } | null, private eye: () => THREE.Vector3 | null, private now = () => performance.now()) {}

  /** Keep looking this way. With `point`, at something that may move. */
  hold(view: View, name = '', point: (() => THREE.Vector3 | null) | null = null): void {
    const body = this.body(), eye = this.eye();
    if (!body || !eye) return;
    const aim = point?.(), straight = aim ? toward(eye, aim) : null;
    this.held = {
      view, name, from: body.position.clone(), at: this.now(), point: straight ? point : null,
      off: straight ? { yaw: wrap(view.yaw - straight.yaw), pitch: view.pitch - straight.pitch } : { yaw: 0, pitch: 0 },
    };
  }

  release(): void { this.held = null; }

  /** True while the agent looks somewhere it chose, rather than wherever its body faces. */
  get chosen(): boolean {
    const h = this.held, body = this.body();
    if (h && (!body || this.now() - h.at > KEEPS_FOR || Math.hypot(body.position.x - h.from.x, body.position.z - h.from.z) > STAYS_WITHIN)) this.held = null;
    return this.held !== null;
  }

  get name(): string { return this.chosen ? this.held!.name : ''; }

  get current(): View {
    if (!this.chosen) return { yaw: this.body()?.yaw ?? 0, pitch: REST_PITCH, zoom: 1 };
    const { view, point, off } = this.held!, aim = point?.(), eye = this.eye();
    if (!aim || !eye) return view;
    const straight = toward(eye, aim);
    return { ...view, yaw: wrap(straight.yaw + off.yaw), pitch: straight.pitch + off.pitch };
  }

  /** A point for the head to turn to, or null when it is free. */
  get point(): THREE.Vector3 | null {
    const eye = this.chosen ? this.eye() : null;
    if (!eye) return null;
    const { yaw, pitch } = this.current;
    return new THREE.Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)).multiplyScalar(4).add(eye);
  }

  /** In words and degrees, for the agent itself. */
  describe(): Record<string, unknown> {
    const v = this.current, body = this.body(), round = (a: number) => Math.round(THREE.MathUtils.radToDeg(a));
    return {
      ...(this.name ? { at: this.name } : {}),
      rightOfBody: -round(wrap(v.yaw - (body?.yaw ?? 0))) || 0, up: round(v.pitch), zoom: Math.round(v.zoom * 10) / 10,
      picture: { wide: 2 * round(halfWide(v.zoom)), high: 2 * round(Math.atan(Math.tan(halfWide(v.zoom)) * 9 / 16)) },
    };
  }
}
