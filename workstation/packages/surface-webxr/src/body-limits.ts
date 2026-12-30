// @ts-nocheck
import * as THREE from 'three';

/**
 * Keeps a live body plausible.
 *
 * The motion model invents each moment from the last one. It knows nothing about the chair the
 * scene has put the body on, so a seated body slowly turns into one that kneels, stands or lies
 * back while its hips are still held at the height of the seat. Here the scene has the last
 * word: on a seat, the hips and legs belong to the seat, the back stays within what a sitting
 * person does, and the model's own movement plays within those limits. Hands, arms, talking and
 * looking around stay the model's.
 *
 * Works on the source skeleton (rest rotations are identity: Y up, facing +Z, arms straight out).
 */

const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0);
const clamp = THREE.MathUtils.clamp;

/** Follows `v` for most of the range, then flattens out, so a limit is never felt as a stop. */
export function soften(v: number, low: number, high: number): number {
  const limit = v < 0 ? -low : high;
  if (limit <= 0) return 0;
  const free = limit * 0.6, size = Math.abs(v);
  if (size <= free) return v;
  return Math.sign(v) * (free + (limit - free) * Math.tanh((size - free) / (limit - free)));
}

/** A rotation as axis times angle, the short way round. */
function toVector(q: THREE.Quaternion, out: THREE.Vector3): THREE.Vector3 {
  const s = q.w < 0 ? -1 : 1, w = clamp(q.w * s, -1, 1), n = Math.sqrt(Math.max(0, 1 - w * w));
  const k = n < 1e-5 ? 2 : (2 * Math.acos(w)) / n;
  return out.set(q.x * s * k, q.y * s * k, q.z * s * k);
}
function fromVector(v: THREE.Vector3, share = 1): THREE.Quaternion {
  const angle = v.length();
  return angle < 1e-6 ? new THREE.Quaternion() : new THREE.Quaternion().setFromAxisAngle(v.clone().divideScalar(angle), angle * share);
}
const euler = (x: number, y = 0, z = 0) => new THREE.Quaternion().setFromAxisAngle(Y, y).multiply(new THREE.Quaternion().setFromAxisAngle(X, x)).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), z));
/** Rotation that takes the rest arm (out along `side` X, palm down) to point along `dir`, with its back toward `up`. */
function aimArm(side: number, dir: THREE.Vector3, up: THREE.Vector3): THREE.Quaternion {
  const x = dir.clone().normalize().multiplyScalar(side), z = x.clone().cross(up).normalize(), y = z.clone().cross(x);
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}

/** Limits per axis in radians: x forward/back, y turning, z leaning to a side. */
const HIPS = { x: [-0.1, 0.12], y: 0.15, z: 0.06 };
const BACK = { x: [-0.1, 0.38], y: 0.3, z: 0.14 };
const NECK = { x: [-0.5, 0.6], y: 0.95, z: 0.3 };
const LEG_PLAY = 0.09;

function limited(q: THREE.Quaternion, range: any): THREE.Vector3 {
  const v = toVector(q, new THREE.Vector3());
  return v.set(soften(v.x, range.x[0], range.x[1]), soften(v.y, -range.y, range.y), soften(v.z, -range.z, range.z));
}

export interface Seat {
  /** Hip joint height above the floor the body stands on, and the leg it has to fold. All in one unit. */
  hip: number; thigh: number; shin: number; ankle: number;
}
/** Where the head should turn, relative to the way the body faces (radians; `weight` 0 to 1). */
export interface Gaze { yaw: number; pitch: number; weight: number; }

export class BodyLimits {
  private at: Record<string, number> = {};
  private usable = false;

  constructor(joints: string[], private parents: number[]) {
    joints.forEach((name, i) => { this.at[name] = i; });
    this.usable = ['Hips', 'Spine1', 'Spine2', 'Chest', 'Neck1', 'Head'].every((n) => n in this.at);
  }

  /**
   * `global` holds every joint's rotation in the body's space and is changed in place.
   * `local` is the same pose relative to each parent. `seated` runs from 0 (standing) to 1.
   */
  apply(global: THREE.Quaternion[], local: THREE.Quaternion[], seated: number, seat: Seat | null, gaze: Gaze | null): void {
    if (!this.usable) return;
    const { at } = this, want = new Map<number, THREE.Quaternion>(), always = new Set<number>();
    const between = (a: string, b: string) => global[at[a]].clone().invert().multiply(global[at[b]]);
    const sit = seat ? clamp(seated, 0, 1) : 0;

    const back = between('Hips', 'Chest'), neck = between('Chest', 'Head');
    let chest = global[at.Chest];
    if (sit > 0) {
      const hips = fromVector(limited(global[at.Hips], HIPS));
      want.set(at.Hips, hips);
      this.correct(global, 'Hips', hips, back, limited(back, BACK), ['Spine1', 'Spine2', 'Chest'], want);
      chest = chest.clone().slerp(want.get(at.Chest)!, sit);
      this.legs(global, seat!, want);
      this.arms(global, chest, want);
    }

    // The head: what the model does, steered toward what it should look at, never past what a neck can do.
    const turn = toVector(neck, new THREE.Vector3());
    if (gaze && gaze.weight > 0.001) {
      const facing = chest.clone().invert().multiply(euler(-gaze.pitch, gaze.yaw));
      turn.lerp(toVector(facing, new THREE.Vector3()), clamp(gaze.weight, 0, 1));
    }
    turn.set(soften(turn.x, NECK.x[0], NECK.x[1]), soften(turn.y, -NECK.y, NECK.y), soften(turn.z, -NECK.z, NECK.z));
    // Nothing to correct leaves standing motion exactly as it was made.
    if (sit > 0 || fromVector(turn).angleTo(neck) > 1e-4) {
      const chain = ['Neck1', 'Neck2', 'Head'].filter((n) => n in at);
      this.correct(global, 'Chest', chest, neck, turn, chain, want);
      for (const n of chain) always.add(at[n]);
    }
    if (!want.size) return;

    for (let i = 0; i < global.length; i++) {
      const p = this.parents[i];
      if (p < 0) global[i].copy(global[i]); else global[i].multiplyQuaternions(global[p], local[i]);
      const target = want.get(i);
      if (target) global[i].slerp(target, always.has(i) ? 1 : sit);
    }
  }

  /** Spread the difference between a bend as made and as allowed over the joints that make it. */
  private correct(global: THREE.Quaternion[], from: string, base: THREE.Quaternion, made: THREE.Quaternion, allowed: THREE.Vector3, chain: string[], want: Map<number, THREE.Quaternion>): void {
    const fix = toVector(fromVector(allowed).multiply(made.clone().invert()), new THREE.Vector3()), origin = global[this.at[from]].clone().invert();
    chain.forEach((n, i) => want.set(this.at[n], base.clone().multiply(fromVector(fix, (i + 1) / chain.length)).multiply(origin).multiply(global[this.at[n]])));
  }

  /** Thighs along the seat, shins down: feet on the floor when it is in reach, else hanging as on a stool. */
  private legs(global: THREE.Quaternion[], s: Seat, want: Map<number, THREE.Quaternion>): void {
    const onFloor = s.ankle + s.shin, hanging = s.hip - Math.sin(0.09) * s.thigh;
    const floor = hanging <= onFloor, knee = floor ? onFloor : hanging;
    // Down is positive. A low seat brings the knees up.
    const drop = clamp(Math.asin(clamp((s.hip - knee) / s.thigh, -1, 1)), -0.55, 0.45);
    const bend = floor ? 0 : 0.06;
    for (const [side, out] of [['Left', 0.13], ['Right', -0.13]] as const) {
      const pose: Record<string, THREE.Quaternion> = {
        Leg: euler(-(Math.PI / 2 - drop), out), Shin: euler(bend, out * 0.7), Foot: euler(floor ? 0 : 0.28, out),
      };
      pose.ToeBase = pose.Foot;
      for (const [part, q] of Object.entries(pose)) {
        const i = this.at[side + part];
        if (i == null) continue;
        // A little of the model's own movement, so the legs are not made of stone.
        const own = toVector(global[i].clone().multiply(q.clone().invert()), new THREE.Vector3());
        const play = !floor ? LEG_PLAY : part === 'Leg' || part === 'Shin' ? 0.02 : 0; // feet stay planted
        own.set(clamp(own.x, -play, play), clamp(own.y, -play, play), clamp(own.z, -play, play));
        // Beyond a sitting leg the model is doing something else entirely: follow it less, not more.
        const far = global[i].angleTo(q);
        want.set(i, fromVector(own, far < 0.4 ? 1 : Math.max(0, 1 - (far - 0.4) * 2)).multiply(q));
      }
    }
  }

  /** Arms that would hang through the seat rest on the thighs instead. Anything livelier is left alone. */
  private arms(global: THREE.Quaternion[], chest: THREE.Quaternion, want: Map<number, THREE.Quaternion>): void {
    const { at } = this;
    for (const [side, sign] of [['Left', 1], ['Right', -1]] as const) {
      const arm = at[`${side}Arm`], fore = at[`${side}ForeArm`], hand = at[`${side}Hand`];
      if (arm == null || fore == null || hand == null) continue;
      const toBody = chest.clone().multiply(global[at.Chest].clone().invert());
      const upper = toBody.clone().multiply(global[arm]), lower = toBody.clone().multiply(global[fore]);
      const reach = new THREE.Vector3(sign, 0, 0).applyQuaternion(upper).add(new THREE.Vector3(sign, 0, 0).applyQuaternion(lower));
      // -2 is an arm hanging straight down; a hand in the lap is about -1.3.
      const hang = THREE.MathUtils.smoothstep(-reach.y, 1.2, 1.75);
      // Reaching behind the back, through the backrest.
      const behind = THREE.MathUtils.smoothstep(-reach.z, 0.1, 0.7);
      const rest = Math.max(hang, behind);
      const lap = {
        [arm]: aimArm(sign, new THREE.Vector3(sign * 0.2, -1, 0.32), new THREE.Vector3(sign, 0.2, 0)),
        [fore]: aimArm(sign, new THREE.Vector3(sign * -0.22, -0.42, 0.9), Y),
        [hand]: aimArm(sign, new THREE.Vector3(sign * -0.18, -0.12, 0.95), Y),
      };
      const as = { [arm]: upper, [fore]: lower, [hand]: toBody.clone().multiply(global[hand]) };
      for (const i of [arm, fore, hand]) want.set(i, as[i].slerp(lap[i], rest));
    }
  }
}

/** Turns a point to look at into a steady gaze: no snapping, no following something behind the back. */
export class GazeKeeper {
  readonly gaze: Gaze = { yaw: 0, pitch: 0, weight: 0 };
  private looking = false;

  update(dt: number, target: { yaw: number; pitch: number } | null, weight = 1): Gaze {
    const g = this.gaze;
    // It lets go of what passes behind the shoulder, and picks it up again only well in front.
    this.looking = Boolean(target) && Math.abs(target!.yaw) < (this.looking ? 1.75 : 1.4);
    const ease = 1 - Math.exp(-dt * 4), step = dt * 2; // radians per second at most
    if (this.looking) {
      const yaw = clamp(target!.yaw, -1, 1), pitch = clamp(target!.pitch, -0.45, 0.4);
      if (g.weight < 0.02) { g.yaw = yaw; g.pitch = pitch; }
      g.yaw += clamp((yaw - g.yaw) * ease, -step, step);
      g.pitch += clamp((pitch - g.pitch) * ease, -step, step);
    }
    g.weight += clamp(((this.looking ? 0.8 * clamp(weight, 0, 1) : 0) - g.weight) * ease, -step, step);
    return g;
  }
}
