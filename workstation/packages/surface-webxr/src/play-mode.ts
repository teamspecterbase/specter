import * as THREE from 'three';
import { typing } from './life-camera.js';
import type { PlayArea } from './play-area.js';
import type { WorldMap } from './world-map.js';

/**
 * Play, pause and stop. Playing puts you on the ground in the scene, in first person, with the
 * editor out of the way. Stopping puts the scene back the way it was when you pressed play.
 */

const EYE = 1.65;
const WALK = 1.9;
const RUN = 4.2;

export interface PlayModeOptions {
  camera: THREE.PerspectiveCamera;
  controls: any;
  canvas: HTMLCanvasElement;
  area: PlayArea;
  map: () => WorldMap | null;
  agent: () => THREE.Vector3 | null;
  /** Save what stopping should restore; returns the function that restores it. */
  snapshot: () => () => void;
  say: (text: string) => void;
  onChange: (state: { playing: boolean; paused: boolean; firstPerson: boolean }) => void;
  resize: () => void;
  /** Pull a camera position in front of walls and ceilings. */
  clear: (target: THREE.Vector3, position: THREE.Vector3) => THREE.Vector3;
}

export class PlayMode {
  playing = false;
  paused = false;
  firstPerson = false;
  /** Where the player's feet are while playing. */
  readonly feet = new THREE.Vector3();
  private yaw = 0;
  private pitch = 0;
  private keys = new Set<string>();
  private rise = 0;
  private airborne = 0;
  private restore: (() => void) | null = null;
  private ui: { hint: HTMLElement; talk: HTMLInputElement; cross: HTMLElement; cover: HTMLElement; play: HTMLElement; pause: HTMLElement; stop: HTMLElement };

  constructor(private o: PlayModeOptions) {
    const $ = (id: string) => document.getElementById(id)!;
    this.ui = {
      hint: $('ws-play-hint'), talk: $('ws-play-talk') as HTMLInputElement, cross: $('ws-crosshair'), cover: $('ws-paused'),
      play: $('ws-play'), pause: $('ws-pause'), stop: $('ws-stop'),
    };
    this.ui.play.addEventListener('click', () => { (document.activeElement as HTMLElement)?.blur(); this.play(); });
    this.ui.pause.addEventListener('click', () => { (document.activeElement as HTMLElement)?.blur(); this.pause(); });
    this.ui.stop.addEventListener('click', () => { (document.activeElement as HTMLElement)?.blur(); this.stop(); });

    document.addEventListener('mousemove', (e) => {
      if (document.pointerLockElement !== o.canvas) return;
      this.yaw -= e.movementX * 0.0022;
      this.pitch = THREE.MathUtils.clamp(this.pitch - e.movementY * 0.0022, -1.45, 1.45);
    });
    document.addEventListener('pointerlockchange', () => { if (!document.pointerLockElement) this.keys.clear(); this.sync(); });
    // Editor dragging has no business with a captured mouse.
    o.canvas.addEventListener('pointerdown', (e) => { if (this.firstPerson) { this.o.area.closeMenu(); e.stopImmediatePropagation(); } }, true);
    o.canvas.addEventListener('mousedown', (e) => {
      if (!this.firstPerson) return;
      if (document.pointerLockElement !== o.canvas) { if (e.button === 0 && !this.o.area.menuOpen) this.lock(); return; }
      const pick = o.area.pickCentre();
      if (e.button === 0 && pick?.kind === 'agent') o.area.select(true);
      if (e.button === 2 && pick) this.menu(pick);
    });
    window.addEventListener('keydown', (e) => {
      if (!this.playing || typing(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^Key[WASD]$|^Arrow|^Shift|^Space$/.test(e.code) && this.firstPerson) { this.keys.add(e.code); e.preventDefault(); }
      if (e.repeat) return;
      if (e.code === 'KeyV') this.setView(!this.firstPerson);
      else if (e.code === 'KeyP') this.pause();
      else if (e.code === 'KeyT' || e.code === 'Enter') { e.preventDefault(); this.talk(); }
      else if (e.code === 'KeyE' && this.firstPerson) { e.preventDefault(); const pick = o.area.pickCentre(); if (pick) this.menu(pick); }
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
    this.ui.talk.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && this.ui.talk.value.trim()) o.say(this.ui.talk.value.trim());
      if (e.key === 'Enter' || e.key === 'Escape') { this.ui.talk.value = ''; this.ui.talk.blur(); this.ui.talk.hidden = true; if (this.firstPerson) this.lock(); }
    });
    this.sync();
  }

  /** The user's own eyes, when they are standing in the scene. */
  get eye(): THREE.Vector3 | null { return this.playing && this.firstPerson ? this.o.camera.position : null; }

  play(): void {
    if (this.playing) { if (this.paused) this.pause(); else if (this.firstPerson) this.lock(); return; }
    this.restore = this.o.snapshot();
    this.playing = true;
    this.paused = false;
    document.body.classList.add('ws-playing');
    this.o.resize();
    const agent = this.o.agent(), map = this.o.map(), { camera, controls } = this.o;
    // Start where the camera already was, on the ground, looking the same way.
    const start = camera.position.clone().lerp(controls.target, 0.25);
    start.y = agent?.y ?? 0;
    this.feet.copy(map?.nearest(start, 5, 0.3) ?? (agent && map ? map.nearest(agent.clone().add(new THREE.Vector3(0, 0, 1.8)), 4, 0.3) ?? start : start));
    const look = agent && agent.distanceTo(this.feet) < 25 ? agent : controls.target;
    this.yaw = Math.atan2(-(look.x - this.feet.x), -(look.z - this.feet.z));
    this.pitch = -0.04;
    this.setView(true);
  }

  pause(): void {
    this.paused = !this.paused;
    if (this.paused && document.pointerLockElement) document.exitPointerLock();
    else if (!this.paused && this.playing && this.firstPerson) this.lock();
    this.sync();
  }

  stop(): void {
    if (!this.playing && !this.paused) return;
    const wasPlaying = this.playing;
    this.playing = this.paused = this.firstPerson = false;
    this.keys.clear();
    if (document.pointerLockElement) document.exitPointerLock();
    document.body.classList.remove('ws-playing');
    this.o.controls.enabled = true;
    this.setLens(60);
    this.o.resize();
    if (wasPlaying) this.restore?.();
    this.restore = null;
    this.sync();
  }

  /** First person, or the overhead camera, without leaving play. */
  setView(firstPerson: boolean): void {
    const { camera, controls } = this.o;
    this.firstPerson = firstPerson;
    controls.enabled = !firstPerson;
    if (firstPerson) { this.setLens(70); this.lock(); this.place(0); }
    else {
      if (document.pointerLockElement) document.exitPointerLock();
      this.setLens(60);
      const target = (this.o.agent() ?? this.feet).clone().add(new THREE.Vector3(0, 1, 0));
      controls.target.copy(target);
      const back = new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
      camera.position.copy(this.o.clear(target, target.clone().addScaledVector(back, 4.5).add(new THREE.Vector3(0, 2.4, 0))));
      controls.update();
    }
    this.sync();
  }

  private setLens(fov: number) { this.o.camera.fov = fov; this.o.camera.updateProjectionMatrix(); }

  private lock(): void {
    // Some browsers refuse right after Esc; clicking the view asks again.
    try { const p = this.o.canvas.requestPointerLock() as unknown as Promise<void> | undefined; p?.catch?.(() => { }); } catch { /* click to retry */ }
  }

  private menu(pick: NonNullable<ReturnType<PlayArea['pick']>>): void {
    if (document.pointerLockElement) document.exitPointerLock();
    this.keys.clear();
    const r = this.o.canvas.getBoundingClientRect();
    // Wait for the pointer to come back, then return to looking around once a choice is made.
    setTimeout(() => this.o.area.openMenu(pick, r.left + r.width / 2, r.top + r.height / 2, () => { if (this.firstPerson && !this.paused) this.lock(); }), 30);
  }

  private talk(): void {
    if (document.pointerLockElement) document.exitPointerLock();
    this.keys.clear();
    this.ui.talk.hidden = false;
    this.ui.talk.focus();
  }

  update(dt: number): void {
    if (!this.playing || !this.firstPerson) return;
    const step = this.paused ? 0 : Math.min(dt, 0.1);
    const on = (...codes: string[]) => Number(codes.some((c) => this.keys.has(c)));
    const ahead = on('KeyW', 'ArrowUp') - on('KeyS', 'ArrowDown'), right = on('KeyD', 'ArrowRight') - on('KeyA', 'ArrowLeft');
    if (step && (ahead || right)) {
      const speed = (on('ShiftLeft', 'ShiftRight') ? RUN : WALK) * step / Math.hypot(ahead, right);
      const dx = (-Math.sin(this.yaw) * ahead + Math.cos(this.yaw) * right) * speed;
      const dz = (-Math.cos(this.yaw) * ahead - Math.sin(this.yaw) * right) * speed;
      const map = this.o.map();
      if (map) map.slide(this.feet, dx, dz, 0.2);
      else { this.feet.x += dx; this.feet.z += dz; }
      // People do not walk through each other.
      const agent = this.o.agent();
      if (agent) {
        const ox = this.feet.x - agent.x, oz = this.feet.z - agent.z, gap = Math.hypot(ox, oz);
        if (gap < 0.5 && gap > 1e-4 && Math.abs(agent.y - this.feet.y) < 1) {
          const px = (ox / gap) * (0.5 - gap), pz = (oz / gap) * (0.5 - gap);
          if (map) map.slide(this.feet, px, pz, 0.15); else { this.feet.x += px; this.feet.z += pz; }
        }
      }
    }
    if (step) {
      if (on('Space') && this.airborne <= 0) this.rise = 3.1;
      if (this.rise || this.airborne > 0) {
        this.airborne += this.rise * step;
        this.rise -= 9.8 * step;
        if (this.airborne <= 0) { this.airborne = 0; this.rise = 0; }
      }
    }
    this.place(step);
    this.o.camera.updateMatrixWorld();
    this.o.area.lookAtCentre();
  }

  private place(dt: number): void {
    const { camera } = this.o;
    const y = this.feet.y + EYE + this.airborne;
    camera.position.set(this.feet.x, dt ? camera.position.y + (y - camera.position.y) * Math.min(1, dt * 14) : y, this.feet.z);
    camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
  }

  private sync(): void {
    const locked = document.pointerLockElement === this.o.canvas;
    const { play, pause, stop, hint, cross, cover } = this.ui;
    play.classList.toggle('on', this.playing && !this.paused);
    play.setAttribute('aria-pressed', String(this.playing));
    pause.classList.toggle('on', this.paused);
    pause.setAttribute('aria-pressed', String(this.paused));
    (stop as HTMLButtonElement).disabled = !this.playing && !this.paused;
    cross.hidden = !(this.firstPerson && locked);
    cover.hidden = !this.paused;
    hint.hidden = !this.playing || this.paused;
    hint.textContent = !this.firstPerson
      ? 'Double-click to select or send · Right-click for actions · T talk · V first person · P pause'
      : locked ? 'WASD move · Shift run · E actions · T talk · V overhead · P pause · Esc free the mouse' : 'Click to look around · E actions · T talk · V overhead';
    this.o.onChange({ playing: this.playing, paused: this.paused, firstPerson: this.firstPerson });
  }
}
