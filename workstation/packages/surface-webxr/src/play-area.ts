import * as THREE from 'three';
import { OVERLAY_LAYER, type AgentSight, type Thing } from './agent-sight.js';
import type { AgentOrders, OrderResult } from './agent-orders.js';
import type { WorldMap } from './world-map.js';

/**
 * The viewport as a life sim: pick an agent, send it places, tell it what to do with things.
 *
 *   Double-click an agent      select it (stays selected)
 *   Double-click anywhere else the selected agent walks there
 *   Right-click                what can be done here, with this
 *   Esc                        close the menu, then let go of the selection
 */

export type Pick =
  | { kind: 'agent'; point: THREE.Vector3 }
  | { kind: 'thing'; thing: Thing; point: THREE.Vector3 }
  | { kind: 'spot'; point: THREE.Vector3 };

export interface MenuItem { label: string; hint?: string; run?: () => void; ask?: { placeholder: string; send: (text: string) => void }; separator?: boolean; }

export interface PlayAreaOptions {
  canvas: HTMLCanvasElement;
  camera: THREE.PerspectiveCamera;
  scene: THREE.Scene;
  environment: () => THREE.Object3D;
  spawned: () => THREE.Object3D[];
  body: () => { group: THREE.Group; height: number } | null;
  agentName: () => string;
  sight: AgentSight;
  orders: AgentOrders;
  map: () => WorldMap | null;
  /** Say something to the agent about a place or thing. */
  tell: (text: string, about: Pick | null) => void;
  gesture: (name: string) => void;
  follow: () => void;
  teleport: (point: THREE.Vector3) => void;
  focusCamera: (point: THREE.Vector3) => void;
  notify: (text: string) => void;
  /** False while another tool, a dialog or a headset owns the pointer. */
  active: () => boolean;
  faceToward: (point: THREE.Vector3) => void;
  /** Walk up to wherever the user is. */
  comeHere: () => Promise<OrderResult>;
  /** More to choose from; `only` in place of the usual. */
  extra?: (pick: Pick) => { only?: boolean; items: MenuItem[] } | null;
}

const DRAG_PIXELS = 5;

export class PlayArea {
  selected = false;
  hovered = false;
  onSelect: ((selected: boolean) => void) | null = null;
  private ray = new THREE.Raycaster();
  private ring: THREE.Mesh;
  private goal: THREE.Mesh;
  private trail: THREE.Points;
  private pressed: { x: number; y: number; button: number } | null = null;
  private time = 0;
  private menu: HTMLElement;

  constructor(private o: PlayAreaOptions) {
    const mark = (inner: number, outer: number) => {
      const m = new THREE.Mesh(
        new THREE.RingGeometry(inner, outer, 48).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }),
      );
      m.visible = false;
      m.renderOrder = 5;
      m.layers.set(OVERLAY_LAYER);
      o.scene.add(m);
      return m;
    };
    this.ring = mark(0.36, 0.41);
    this.goal = mark(0.13, 0.19);
    this.trail = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ color: 0xffffff, size: 5, sizeAttenuation: false, transparent: true, opacity: 0.55, depthWrite: false, toneMapped: false }));
    this.trail.visible = false;
    this.trail.layers.set(OVERLAY_LAYER);
    this.trail.frustumCulled = false;
    o.scene.add(this.trail);
    o.camera.layers.enable(OVERLAY_LAYER);
    o.orders.onRoute = (route) => this.showRoute(route);

    this.menu = document.createElement('div');
    this.menu.className = 'ws-orders';
    this.menu.setAttribute('role', 'menu');
    this.menu.hidden = true;
    document.body.appendChild(this.menu);

    const c = o.canvas;
    c.addEventListener('pointerdown', (e) => { this.closeMenu(); this.pressed = { x: e.clientX, y: e.clientY, button: e.button }; });
    c.addEventListener('pointermove', (e) => {
      if (e.buttons || !o.active() || document.pointerLockElement) return;
      const hovered = this.hitsAgent(this.aim(e.clientX, e.clientY)) != null;
      if (hovered !== this.hovered) { this.hovered = hovered; c.style.cursor = hovered ? 'pointer' : ''; }
    });
    c.addEventListener('pointerleave', () => { this.hovered = false; });
    // Right-drag moves the camera; a right-click that stayed put opens the menu.
    c.addEventListener('pointerup', (e) => {
      const p = this.pressed;
      this.pressed = null;
      if (!p || p.button !== 2 || e.button !== 2 || Math.hypot(e.clientX - p.x, e.clientY - p.y) > DRAG_PIXELS || !o.active() || document.pointerLockElement) return;
      const pick = this.pick(e.clientX, e.clientY);
      if (pick) this.openMenu(pick, e.clientX, e.clientY);
    });
    c.addEventListener('dblclick', (e) => {
      if (!o.active() || document.pointerLockElement) return;
      this.act(this.pick(e.clientX, e.clientY));
    });
    document.addEventListener('pointerdown', (e) => { if (!this.menu.hidden && !this.menu.contains(e.target as Node) && e.target !== c) this.closeMenu(); });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || document.pointerLockElement) return;
      if (!this.menu.hidden) { this.closeMenu(); e.stopPropagation(); }
      else if (this.selected && !/^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement)?.tagName) && !document.querySelector('.modal-backdrop.open')) this.select(false);
    }, true);
    window.addEventListener('blur', () => this.closeMenu());
  }

  /** What a double-click means: choose the agent, or send it there. */
  act(pick: Pick | null): void {
    if (!pick) return;
    if (pick.kind === 'agent') { this.select(true); this.did('select'); return; }
    if (!this.selected) { this.o.focusCamera(pick.point); return; }
    this.did('walk');
    if (pick.kind === 'thing' && !this.o.map()?.groundAt(pick.point.x, pick.point.z)) this.order(`go to the ${pick.thing.name}`, () => this.o.orders.approach(pick.thing));
    else this.order(`walk to a spot ${this.o.sight.describeSpot(pick.point)}`, () => this.o.orders.walkTo(pick.point));
  }

  /** For the first-run tour. */
  private did(what: string): void { document.dispatchEvent(new CustomEvent('ws:did', { detail: what })); }

  pointerIsFree(): boolean { return this.o.active() && this.menu.hidden; }

  select(on: boolean): void {
    if (this.selected === on) return;
    this.selected = on;
    this.onSelect?.(on);
  }

  private order(what: string, run: () => Promise<OrderResult>): void {
    void this.o.orders.directed(what, run()).then((r) => {
      if (!r.ok && !/changed course|told to stop|stopped on the way/.test(r.detail)) this.o.notify(`${this.o.agentName()} can't: ${r.detail}.`);
    });
  }

  private aim(clientX: number, clientY: number): THREE.Ray {
    const r = this.o.canvas.getBoundingClientRect();
    this.ray.setFromCamera(new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1), this.o.camera);
    return this.ray.ray;
  }

  /** Distance to the agent's body along a ray (as a capsule: quick, and forgiving to click). */
  private hitsAgent(ray: THREE.Ray): number | null {
    const body = this.o.body();
    if (!body) return null;
    const foot = body.group.position.clone().add(new THREE.Vector3(0, 0.25, 0)), head = foot.clone().add(new THREE.Vector3(0, body.height - 0.4, 0));
    const onRay = new THREE.Vector3();
    const gap = ray.distanceSqToSegment(foot, head, onRay);
    return gap < 0.25 ** 2 ? onRay.distanceTo(ray.origin) : null;
  }

  /** Whether the middle of the view is on the agent (first person has no cursor to hover with). */
  lookAtCentre(): void {
    const r = this.o.canvas.getBoundingClientRect();
    const at = this.hitsAgent(this.aim(r.left + r.width / 2, r.top + r.height / 2));
    this.hovered = at != null && at < 8;
  }

  pickCentre(): Pick | null {
    const r = this.o.canvas.getBoundingClientRect();
    return this.pick(r.left + r.width / 2, r.top + r.height / 2);
  }

  pick(clientX: number, clientY: number): Pick | null {
    const ray = this.aim(clientX, clientY);
    const agentAt = this.hitsAgent(ray);
    this.ray.far = 200;
    const spawned = this.o.spawned();
    const hits = this.ray.intersectObjects([this.o.environment(), ...spawned].filter((x) => x.visible), true);
    const hit = hits.find((h) => { for (let x: THREE.Object3D | null = h.object; x; x = x.parent) if (!x.visible) return false; return !((h.object as any).material?.transparent && (h.object as any).material.opacity < 0.5); });
    if (agentAt != null && (!hit || agentAt < hit.distance)) return { kind: 'agent', point: ray.at(agentAt, new THREE.Vector3()) };
    if (!hit) {
      const floor = this.o.body()?.group.position.y ?? 0;
      const point = ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -floor), new THREE.Vector3());
      return point && point.distanceTo(ray.origin) < 80 ? { kind: 'spot', point } : null;
    }
    const thing = this.o.sight.thingAt(hit.point);
    return thing ? { kind: 'thing', thing, point: hit.point } : { kind: 'spot', point: hit.point };
  }

  // ── The menu ──────────────────────────────────────────────────────────────

  private items(pick: Pick): { title: string; items: MenuItem[] } {
    const { orders, sight, tell, agentName } = this.o;
    const name = agentName();
    const items: MenuItem[] = [];
    const sitting = Boolean(orders.seatName);
    if (pick.kind === 'agent') {
      items.push({ label: `Say something to ${name}…`, ask: { placeholder: `Message ${name}`, send: (t) => tell(t, null) } });
      items.push({ label: 'Come here', run: () => this.order('come to the user', () => this.o.comeHere()) });
      if (sitting) items.push({ label: 'Stand up', run: () => this.order('stand up', async () => orders.stand()) });
      items.push({ label: 'Wave', run: () => this.o.gesture('wave') }, { label: 'Dance', run: () => this.o.gesture('dance') }, { label: 'Look around', run: () => tell('Look around and tell me what you notice.', null) });
      items.push({ separator: true, label: '' }, { label: 'Follow with the camera', hint: 'F', run: () => this.o.follow() }, { label: 'Stop', run: () => orders.stop() });
      if (this.selected) items.push({ label: 'Deselect', hint: 'Esc', run: () => this.select(false) });
      return { title: name, items };
    }
    const where = pick.kind === 'thing' ? `the ${pick.thing.name}` : sight.describeSpot(pick.point);
    if (pick.kind === 'thing') {
      const t = pick.thing;
      if (t.seat) items.push({ label: 'Sit down', run: () => this.order(`sit on the ${t.name}`, () => orders.sitOn(t)) });
      items.push({ label: 'Go to it', run: () => this.order(`go to the ${t.name}`, () => orders.approach(t)) });
      if (/table|furniture|fixture|vehicle|street/.test(t.kind) && !t.seat) items.push({ label: 'Lean on it', run: () => this.order(`lean on the ${t.name}`, () => orders.interact(t, 'A person leans forward with both hands on a table.', 5)) });
      items.push({ label: 'Reach out and touch it', run: () => this.order(`touch the ${t.name}`, () => orders.interact(t, 'A person reaches forward with their right hand.', 2.5)) });
      items.push({ label: 'Take a look and tell me about it', run: () => { this.order(`take a look at the ${t.name}`, () => orders.approach(t).then((r) => { if (r.ok) setTimeout(() => tell(`Take a look at the ${t.name} in front of you. What do you make of it?`, pick), 700); return r; })); } });
    } else {
      items.push({ label: 'Walk here', hint: 'double-click', run: () => this.order(`walk to a spot ${where}`, () => orders.walkTo(pick.point)) });
      items.push({ label: 'Run here', run: () => this.order(`run to a spot ${where}`, () => orders.walkTo(pick.point, 'fast')) });
      items.push({ label: 'Face this way', run: () => this.o.faceToward(pick.point) });
    }
    items.push({ separator: true, label: '' });
    items.push({ label: pick.kind === 'thing' ? 'Ask about it…' : 'Ask about this spot…', ask: { placeholder: 'What do you want to know?', send: (t) => tell(t, pick) } });
    items.push({ label: `Tell ${name} what to do here…`, ask: { placeholder: 'For example: wait here and wave', send: (t) => tell(t, pick) } });
    items.push({ separator: true, label: '' });
    items.push({ label: `Place ${name} here`, hint: 'instantly', run: () => this.o.teleport(pick.point) });
    items.push({ label: 'Focus the camera here', run: () => this.o.focusCamera(pick.point) });
    return { title: pick.kind === 'thing' ? pick.thing.name : where, items };
  }

  openMenu(pick: Pick, clientX: number, clientY: number, onClose?: () => void): void {
    if (!this.o.body()) return;
    this.select(true);
    this.onMenuClosed = onClose ?? null;
    const usual = this.items(pick), extra = this.o.extra?.(pick), { title } = usual;
    const items = extra?.only ? extra.items : extra ? [...usual.items, { separator: true, label: '' }, ...extra.items] : usual.items;
    const menu = this.menu;
    menu.replaceChildren();
    const head = document.createElement('div');
    head.className = 'ws-orders-title';
    head.textContent = title;
    menu.appendChild(head);
    for (const item of items) {
      if (item.separator) { menu.appendChild(document.createElement('hr')); continue; }
      const button = document.createElement('button');
      button.setAttribute('role', 'menuitem');
      const label = document.createElement('span');
      label.textContent = item.label;
      button.appendChild(label);
      if (item.hint) { const hint = document.createElement('kbd'); hint.textContent = item.hint; button.appendChild(hint); }
      button.addEventListener('click', () => {
        if (item.ask) this.askIn(button, item.ask);
        else { this.closeMenu(); item.run?.(); }
      });
      menu.appendChild(button);
    }
    menu.hidden = false;
    const w = menu.offsetWidth, h = menu.offsetHeight;
    menu.style.left = `${Math.max(6, Math.min(clientX + 2, window.innerWidth - w - 6))}px`;
    menu.style.top = `${Math.max(6, Math.min(clientY + 2, window.innerHeight - h - 6))}px`;
    if (pick.kind !== 'agent') this.showGoal(pick.point);
    (menu.querySelector('button') as HTMLElement)?.focus({ preventScroll: true });
    menu.onkeydown = (e) => {
      const buttons = [...menu.querySelectorAll('button')] as HTMLElement[];
      const i = buttons.indexOf(document.activeElement as HTMLElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        buttons[(i + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
      }
      e.stopPropagation();
      if (e.key === 'Escape') this.closeMenu();
    };
  }

  private onMenuClosed: (() => void) | null = null;

  private askIn(button: HTMLElement, ask: NonNullable<MenuItem['ask']>): void {
    const input = document.createElement('input');
    input.className = 'ws-orders-input';
    input.placeholder = ask.placeholder;
    input.setAttribute('aria-label', ask.placeholder);
    button.replaceWith(input);
    input.focus();
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') this.closeMenu();
      if (e.key === 'Enter' && input.value.trim()) { const text = input.value.trim(); this.closeMenu(); ask.send(text); }
    });
  }

  get menuOpen(): boolean { return !this.menu.hidden; }

  closeMenu(): void {
    if (this.menu.hidden) return;
    this.menu.hidden = true;
    if (!this.trail.visible) this.goal.visible = false;
    const closed = this.onMenuClosed;
    this.onMenuClosed = null;
    closed?.();
  }

  // ── Marks on the ground ───────────────────────────────────────────────────

  private showGoal(point: THREE.Vector3): void {
    const ground = this.o.map()?.groundAt(point.x, point.z) ?? point.y;
    this.goal.position.set(point.x, ground + 0.03, point.z);
    this.goal.visible = true;
  }

  private showRoute(route: THREE.Vector3[] | null): void {
    this.trail.visible = Boolean(route);
    if (!route) { this.goal.visible = false; return; }
    this.showGoal(route[route.length - 1]);
    const dots: number[] = [], map = this.o.map();
    let from = this.o.body()?.group.position ?? route[0], carry = 0;
    for (const to of route) {
      const length = Math.hypot(to.x - from.x, to.z - from.z);
      for (let d = 0.35 - carry; d < length; d += 0.35) {
        const x = from.x + ((to.x - from.x) * d) / length, z = from.z + ((to.z - from.z) * d) / length;
        dots.push(x, (map?.groundAt(x, z) ?? to.y) + 0.04, z);
      }
      carry = (carry + length) % 0.35;
      from = to;
    }
    this.trail.geometry.dispose();
    this.trail.geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(dots, 3));
  }

  update(dt: number, show: boolean): void {
    this.time += dt;
    const body = this.o.body();
    this.ring.visible = Boolean(body) && this.selected && show;
    if (body) this.ring.position.copy(body.group.position).setY(body.group.position.y + 0.02);
    if (this.goal.visible) this.goal.scale.setScalar(1 + 0.12 * Math.sin(this.time * 5));
    this.o.orders.update();
  }
}
