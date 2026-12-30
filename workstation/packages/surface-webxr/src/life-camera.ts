import * as THREE from 'three';
import type { WorldMap } from './world-map.js';

/**
 * Overhead camera handling in the manner of a life sim, on top of OrbitControls:
 * follow the selected agent, glide to a point, turn with Q and E, and never sink into the ground.
 */
export class LifeCamera {
  following = false;
  private glide: { target: THREE.Vector3; position: THREE.Vector3; fromTarget: THREE.Vector3; fromPosition: THREE.Vector3; t: number; seconds: number } | null = null;
  private lastSpot = new THREE.Vector3();
  private turning = new Set<string>();

  constructor(
    private camera: THREE.PerspectiveCamera,
    private controls: any,
    private agent: () => THREE.Vector3 | null,
    private map: () => WorldMap | null,
    private enabled: () => boolean,
  ) {
    controls.addEventListener('start', () => { this.glide = null; });
    window.addEventListener('keydown', (e) => {
      if (!this.enabled() || e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return;
      if (/^Key[WASD]$|^Arrow/.test(e.code)) { this.following = false; this.glide = null; }
      if (e.code === 'KeyQ' || e.code === 'KeyE') this.turning.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.turning.delete(e.code));
    window.addEventListener('blur', () => this.turning.clear());
    // Panning by hand lets go of whoever the camera was following.
    controls.domElement?.addEventListener('pointermove', (e: PointerEvent) => { if (e.buttons & 2) this.following = false; });
  }

  /** Bring the agent into view and stay with it. */
  follow(on = true): void {
    const agent = this.agent();
    if (!on || !agent) { this.following = false; return; }
    this.following = true;
    this.lastSpot.copy(agent);
    const target = agent.clone().add(new THREE.Vector3(0, 1, 0));
    const offset = this.camera.position.clone().sub(this.controls.target);
    offset.setLength(THREE.MathUtils.clamp(offset.length(), 2.6, 9));
    if (offset.y < 0.6) offset.y = 0.6;
    this.glideTo(target, this.clear(target, target.clone().add(offset)));
  }

  /** Pull a camera position in until nothing solid stands between it and what it looks at. */
  clear(target: THREE.Vector3, position: THREE.Vector3): THREE.Vector3 {
    const map = this.map();
    return map ? target.clone().add(position.clone().sub(target).setLength(map.clearance(target, position))) : position;
  }

  focus(point: THREE.Vector3): void {
    this.following = false;
    const move = point.clone().sub(this.controls.target);
    this.glideTo(point.clone(), this.camera.position.clone().addScaledVector(move, 0.6));
  }

  glideTo(target: THREE.Vector3, position: THREE.Vector3, seconds = 0.55): void {
    this.glide = { target, position, seconds, t: 0, fromTarget: this.controls.target.clone(), fromPosition: this.camera.position.clone() };
  }

  update(dt: number): void {
    if (!this.enabled()) { this.turning.clear(); return; }
    const agent = this.agent();
    if (this.following && agent) {
      const moved = agent.clone().sub(this.lastSpot);
      this.lastSpot.copy(agent);
      if (this.glide) { this.glide.target.add(moved); this.glide.position.add(moved); }
      else { this.camera.position.add(moved); this.controls.target.add(moved); }
    }
    if (this.glide) {
      const g = this.glide;
      g.t = Math.min(1, g.t + dt / g.seconds);
      const k = g.t * g.t * (3 - 2 * g.t);
      this.controls.target.lerpVectors(g.fromTarget, g.target, k);
      this.camera.position.lerpVectors(g.fromPosition, g.position, k);
      if (g.t >= 1) this.glide = null;
    }
    const turn = Number(this.turning.has('KeyQ')) - Number(this.turning.has('KeyE'));
    if (turn) {
      const offset = this.camera.position.clone().sub(this.controls.target).applyAxisAngle(new THREE.Vector3(0, 1, 0), -turn * dt * 1.7);
      this.camera.position.copy(this.controls.target).add(offset);
    }
    const ground = this.map()?.groundAt(this.camera.position.x, this.camera.position.z);
    if (ground != null && this.camera.position.y < ground + 0.25) this.camera.position.y = ground + 0.25;
  }
}

export function typing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return /^(INPUT|TEXTAREA|SELECT)$/.test(el?.tagName ?? '') || Boolean(el?.isContentEditable);
}
