import * as THREE from 'three';
import type { Thing } from '../agent-sight.js';
import { typing } from '../life-camera.js';
import type { MenuItem, Pick } from '../play-area.js';
import { askForScreen, type NewScreen } from './ask.js';
import { ScreenLink, type ScreenInfo } from './link.js';
import { HIGH, Monitor, WIDE } from './monitor.js';
import { centreHeight, findDisplay, findPlace, FLOOR_WIDTH, holds, onDisplay, shifted, type Place } from './places.js';
import { LeanBar } from './lean-bar.js';

/**
 * Real screens in the scene. Agents put them up to show what they are doing, the user can add
 * more, and anyone can step up to one and use it: mouse and keyboard go to the page on it.
 */

export interface ScreensDeps {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  controls: any;
  avatar: any;
  living: any;
  env: any;
  ui: any;
  isAgentPresent: () => boolean;
  isXR: () => boolean;
  agentName: () => string;
  agentSlug: () => string;
  /** The screens changed: show them in the outliner. */
  changed: () => void;
  say: (text: string) => void;
}

interface Shown { info: ScreenInfo; monitor: Monitor; stream?: MediaStream; fps: number; settled: boolean; /** When something new last came to be shown on it. */ came: number; }

const SIZES = [0.62, 1, FLOOR_WIDTH, 2, 2.8];
const LEAN_SECONDS = 0.45;

export type Screens = ReturnType<typeof createScreens>;

export function createScreens(d: ScreensDeps) {
  const { scene, camera, renderer, living, ui } = d;
  const canvas = renderer.domElement;
  const shown = new Map<string, Shown>();
  const sharp = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  let known = false, folder = '', windows = 0, asks = 0;
  let spotForNext: THREE.Vector3 | null = null;
  /** The display the user picked for the next one. */
  let displayForNext: Thing | null = null;

  const KINDS: Record<string, string> = { page: 'showing', file: 'showing the file', terminal: 'showing the output of', work: 'showing current work', window: "showing one of the user's windows" };
  /** For the agent's senses, and for walking around them. */
  const things = (): Thing[] => [...shown.values()].filter((s) => s.settled).map((s) => {
    const p = s.monitor.place!, { width, height } = s.monitor.size, c = Math.abs(Math.cos(p.yaw)), q = Math.abs(Math.sin(p.yaw));
    const label = s.info.kind === 'work' || s.info.kind === 'window' ? '' : ` ${s.info.pageTitle || s.info.title}`;
    return {
      id: s.info.id, name: `screen ${KINDS[s.info.kind]}${label}`, kind: 'screen', front: p.yaw,
      position: p.mount ? [p.position[0], p.position[1] - height / 2, p.position[2]] : p.position,
      size: [width * c + 0.1 + 0.3 * q, p.mount ? height : centreHeight(p, s.monitor.aspect) + height / 2, width * q + 0.1 + 0.3 * c],
    } as Thing;
  });

  // ── What stands where ─────────────────────────────────────────────────────

  const sceneName = () => String(d.env.slug ?? '');
  const ready = () => !d.env.loading && !living.mapping && Boolean(living.map || !d.env.modelRoot);
  const places = (except?: Shown) => [...shown.values()].filter((s) => s !== except && s.monitor.place).map((s) => s.monitor.place!);

  function block(except?: Shown): void {
    living.map?.setObstacles(places(except).filter((p) => !p.desk).map((p) => {
      const x = Math.cos(p.yaw) * p.width / 2, z = -Math.sin(p.yaw) * p.width / 2;
      return [p.position[0] - x, p.position[2] - z, p.position[0] + x, p.position[2] + z];
    }));
  }

  function put(s: Shown, place: Place, tell: 'auto' | 'user' | null): void {
    s.monitor.put(place);
    s.settled = true;
    block();
    if (tell && s.info.kind !== 'window') link.send({ type: 'place', id: s.info.id, place, auto: tell === 'auto' });
  }

  /** Beside the agent it belongs to; what the user adds goes where the user is looking. */
  function settle(s: Shown): void {
    if (s.info.place?.scene === sceneName() && !s.settled) return put(s, s.info.place, null);
    block(s);
    const body = d.isAgentPresent() ? d.avatar.getGroup() as THREE.Group : null;
    const user = s.info.by === 'user' && s.info.kind !== 'work';
    const target = spotForNext && user ? spotForNext : living.play.firstPerson ? living.userGround() : (d.controls.target as THREE.Vector3).clone();
    if (living.map) target.y = living.map.nearest(target, 3, 0.2)?.y ?? target.y;
    else target.y = body?.position.y ?? 0;
    const place = findPlace({
      map: living.map, agent: body && !user ? { position: body.position, yaw: body.rotation.y, seated: Boolean(living.orders.seatName) } : null,
      eye: camera.position, target, things: living.things(), taken: places(s), scene: sceneName(),
    });
    if (user && displayForNext) { const on = displayForNext; displayForNext = spotForNext = null; putOn(s, on); return; }
    if (user && spotForNext) { spotForNext = null; put(s, place, 'user'); return; }
    // In another scene than the one it was put up in, it finds a place without giving up the old one.
    put(s, place, s.info.place ? null : 'auto');
  }

  /** On a display of the scene. Whatever was on it moves to a place of its own. */
  function putOn(s: Shown, display: Thing): void {
    const place = onDisplay(display, sceneName());
    const before = [...shown.values()].filter((o) => o !== s && o.monitor.place && holds(o.monitor.place, display));
    put(s, place, 'user');
    for (const o of before) {
      block(o);
      o.info = { ...o.info, place: null };
      o.settled = false;
      settle(o);
      if (o.info.kind !== 'window') link.send({ type: 'place', id: o.info.id, place: o.monitor.place, auto: false });
    }
  }

  /** The agent puts a screen somewhere. It hears back how that went, so it never says so when it is not true. */
  function putWhereAsked(id: string, how: any, tries = 12): void {
    const s = shown.get(id);
    if (!s || !ready() || (!s.settled && tries)) { if (tries) setTimeout(() => putWhereAsked(id, how, tries - 1), 250); return; }
    const all = living.things() as Thing[], displays = all.filter((t) => t.screen);
    const body = d.isAgentPresent() ? d.avatar.getGroup() as THREE.Group : null, from = body?.position ?? camera.position;
    const answer = (more: Record<string, unknown>): void => { link.send({ type: 'placed', id, on: null, have: displays.map((t) => t.name), ...more }); };
    const on = String(how.on ?? '').trim(), beside = String(how.beside ?? '').trim(), face = String(how.face ?? '').trim();
    const spot = (name: string): THREE.Vector3 | null => /^(user|the user)$/i.test(name) ? camera.position.clone() : /^(me|you|myself)$/i.test(name) ? from.clone()
      : ((t) => t && new THREE.Vector3(...t.position))(living.sight.find(name, from) as Thing | null);
    let display: Thing | null = null, table: Thing | null = null, place = s.monitor.place!;
    if (on) {
      display = findDisplay(all, on, from);
      const other = display ? null : living.sight.find(on, from) as Thing | null;
      if (other && !other.seat && /table|desk|counter|shelf|shelves/.test(`${other.kind} ${other.name}`)) table = other;
      if (!display && !table) return answer({ why: 'there is no such display or table here' });
      if (display) place = onDisplay(display, sceneName());
      else {
        const [x, y, z] = table!.position, yaw = Math.atan2(from.x - x, from.z - z);
        place = { position: [x, y + table!.size[1], z], yaw, width: Math.min(place.width, 0.62), scene: sceneName(), desk: true };
      }
    } else if (beside) {
      const at = spot(beside);
      if (!at) return answer({ why: `there is nothing called "${beside}" here` });
      if (living.map) at.y = living.map.nearest(at, 3, 0.2)?.y ?? from.y;
      place = findPlace({ map: living.map, agent: null, eye: from.clone().setY(from.y + 1.6), target: at, things: all, taken: places(s), scene: sceneName() });
    }
    const exact = ['right', 'up', 'away', 'width', 'turn', 'tilt'].some((k) => Number(how[k]));
    if (exact) place = shifted(place, how, from, s.monitor.aspect);
    if (face) {
      const at = spot(face);
      if (!at) return answer({ why: `there is nothing called "${face}" here` });
      place = { ...place, yaw: Math.atan2(at.x - place.position[0], at.z - place.position[2]) };
    }
    if (!place.mount && !place.desk && living.map) {
      const ground = living.map.groundAt(place.position[0], place.position[2]);
      if (ground == null) return answer({ why: 'there is no free floor there. Use "up" to let it float' });
      place = { ...place, position: [place.position[0], ground, place.position[2]] };
    }
    if (display && !exact && !face) putOn(s, display); else put(s, place, 'user');
    const { width, height } = s.monitor.size, c = s.monitor.centre(new THREE.Vector3()), round = (n: number) => Math.round(n * 100) / 100;
    answer({
      done: true, on: place.on ?? table?.name ?? null,
      where: { width: round(width), height: round(height), middleAboveFloor: round(c.y - from.y), metersAway: round(Math.hypot(c.x - from.x, c.z - from.z)), floats: Boolean(place.mount && !place.on) },
    });
  }

  let sceneWas: unknown = null;
  function settleAll(): void {
    if (!ready()) return;
    if (sceneWas !== d.env.info) {
      sceneWas = d.env.info;
      for (const s of shown.values()) s.settled = false;
    }
    for (const s of shown.values()) if (!s.settled) settle(s);
  }

  function add(info: ScreenInfo): Shown {
    const monitor = new Monitor(info.id, sharp);
    scene.add(monitor.group);
    const s: Shown = { info, monitor, fps: 0, settled: false, came: 0 };
    shown.set(info.id, s);
    if (info.kind === 'page') monitor.message('Opening', info.title);
    else if (info.kind !== 'window') monitor.message(info.title);
    return s;
  }

  function remove(s: Shown): void {
    if (lean?.on === s) stepBack();
    if (moving?.s === s) moving = null;
    s.stream?.getTracks().forEach((t) => t.stop());
    s.monitor.dispose();
    shown.delete(s.info.id);
    block();
    d.changed();
  }

  // ── The agent's side ──────────────────────────────────────────────────────

  const link = new ScreenLink({
    message(m) {
      if (m.type === 'screens') return listed(m.screens as ScreenInfo[], m.folder);
      const s = shown.get(m.id);
      if (m.type === 'doc' && s) { s.monitor.show(m); s.came = performance.now(); }
      else if (m.type === 'problem') { spotForNext = displayForNext = null; if (!dialog?.problem(m)) ui.addNotification(m.text); }
      else if (m.type === 'put') putWhereAsked(m.id, m.how ?? {});
      else if (m.type === 'attend' && s) attend(s);
      else if (m.type === 'opened') {
        // It was already up somewhere: bring it here.
        if (spotForNext && s) { s.info.by = 'user'; s.settled = false; s.info.place = null; settleAll(); }
        spotForNext = displayForNext = null;
        dialog?.opened(m);
      }
      else if (m.type === 'files') dialog?.files(m.files);
    },
    picture(id, jpeg) {
      const s = shown.get(id);
      void Promise.resolve(s?.monitor.picture(jpeg)).then(() => { if (s) s.came = performance.now(); }).finally(() => link.send({ type: 'seen', id }));
    },
    online(on) {
      for (const s of shown.values()) {
        s.fps = 0;
        if (!on && s.info.kind !== 'window') s.monitor.message('Offline', `${d.agentName()} is not connected right now.`);
      }
      if (!on) stepBack();
      d.changed();
    },
  });

  function listed(list: ScreenInfo[], where: string): void {
    folder = where ?? folder;
    const ids = new Set(list.map((i) => i.id));
    for (const s of [...shown.values()]) if (s.info.kind !== 'window' && !ids.has(s.info.id)) remove(s);
    for (const info of list) {
      let s = shown.get(info.id);
      if (!s) {
        s = add(info);
        if (known && info.by !== 'user') ui.addNotification(info.kind === 'work' ? `${d.agentName()} started working. It shows on the screen beside them.` : `${d.agentName()} put up a screen: ${info.title}`);
      }
      const before = s.info;
      s.info = info;
      if (info.problem && info.problem !== before.problem) s.monitor.message('This page could not be shown', info.problem);
      // Moved in another window.
      if (info.place && s.settled && info.place.scene === sceneName() && JSON.stringify(info.place) !== JSON.stringify(before.place) && moving?.s !== s) s.monitor.put(info.place), block();
    }
    known = true;
    bar.sync(lean?.on.info ?? null);
    settleAll();
    d.changed();
  }

  /** The agent is busy with a screen: it goes and stands at it, unless the user has it doing something else. */
  let attended = 0;
  function attend(s: Shown, tries = 6): void {
    if (!d.isAgentPresent()) return;
    if (!s.settled) { if (tries) setTimeout(() => attend(s, tries - 1), 400); return; }
    const now = performance.now(), { orders } = living;
    if (now - attended < 1200 || d.avatar.isWalking() || living.paused || orders.recentDirections().some((o: any) => o.secondsAgo < 20)) return;
    attended = now;
    const thing = things().find((t) => t.id === s.info.id)!, there = s.monitor.centre(new THREE.Vector3());
    if (orders.seatName) d.avatar.setGazeTarget(there);
    else void orders.approach(thing);
  }

  // Pictures only for what is in view, and more of them the closer it is.
  const frustum = new THREE.Frustum(), matrix = new THREE.Matrix4(), v = new THREE.Vector3(), n = new THREE.Vector3(), ball = new THREE.Sphere();
  let nextLook = 0;
  let theirs: { until: number; ids: Set<string> } = { until: 0, ids: new Set() };
  function look(now: number): void {
    if (now < nextLook) return;
    nextLook = now + 400;
    settleAll();
    frustum.setFromProjectionMatrix(matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    let differs = false;
    const want: Record<string, number> = {};
    for (const s of shown.values()) {
      if (s.info.kind === 'window') continue;
      let fps = 0;
      if (!document.hidden && s.settled) {
        s.monitor.centre(v);
        const away = v.distanceTo(camera.position), facing = s.monitor.normal(n).dot(camera.position.clone().sub(v));
        ball.set(v, s.monitor.size.width / 2);
        if (lean?.on === s) fps = 24;
        else if (facing > 0 && (d.isXR() || frustum.intersectsSphere(ball))) fps = away < 3.5 ? 15 : away < 8 ? 6 : 2;
      }
      if (now < theirs.until && theirs.ids.has(s.info.id)) fps = Math.max(fps, 2);
      want[s.info.id] = fps;
      if (fps !== s.fps) { s.fps = fps; differs = true; }
    }
    if (differs) link.send({ type: 'watch', want });
  }

  /** The agent is about to look: what stands in its view shows what is on it now, also when the user looks elsewhere. */
  async function freshen(eye: THREE.Vector3, ahead: THREE.Vector3): Promise<void> {
    const seen = [...shown.values()].filter((s) => {
      if (s.info.kind === 'window' || s.info.problem || !s.monitor.place) return false;
      const to = s.monitor.centre(new THREE.Vector3()).sub(eye), away = to.length();
      return away < 12 && s.monitor.normal(new THREE.Vector3()).dot(to) < 0 && (away < 1 || ahead.dot(to) / away > 0.3);
    });
    const start = performance.now(), late = seen.filter((s) => !s.fps || !s.came);
    if (!seen.length) return;
    theirs = { until: start + 6000, ids: new Set(seen.map((s) => s.info.id)) };
    nextLook = 0;
    look(start);
    while (late.some((s) => s.came < start && performance.now() - start < (s.info.kind !== 'page' ? 400 : s.came ? 1500 : 4000))) await new Promise((r) => setTimeout(r, 60));
  }

  // ── Stepping up to one ────────────────────────────────────────────────────

  let lean: { on: Shown; t: number; leaving: boolean } | null = null;
  const base = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), near: 0.05 };
  let overridden = false;

  function stepUp(s: Shown): void {
    if (d.isXR() || !s.monitor.place) return;
    if (document.pointerLockElement) document.exitPointerLock();
    living.area.closeMenu();
    lean = { on: s, t: lean?.on === s ? lean.t : 0, leaving: false };
    document.body.classList.add('ws-leaning');
    (document.activeElement as HTMLElement)?.blur?.();
    for (const other of shown.values()) other.monitor.highlighted = false;
    bar.sync(s.info);
    nextLook = 0;
  }

  function stepBack(): void {
    if (!lean || lean.leaving) return;
    lean.leaving = true;
    pressed = 0;
    document.body.classList.remove('ws-leaning');
    bar.sync(null);
    canvas.style.cursor = '';
    if (living.play.playing && living.play.firstPerson && !living.play.paused) living.play.play(); // back to looking around
  }

  /** The camera as everything else left it, before anything else moves it on. */
  function before(): void {
    if (!overridden) return;
    camera.position.copy(base.position);
    camera.quaternion.copy(base.quaternion);
    if (camera.near !== base.near) { camera.near = base.near; camera.updateProjectionMatrix(); }
    overridden = false;
  }

  const goal = new THREE.Vector3(), turned = new THREE.Quaternion(), upright = new THREE.Matrix4(), UP = new THREE.Vector3(0, 1, 0);
  function after(dt: number, now: number): void {
    look(now);
    if (!lean || d.isXR()) return;
    lean.on.monitor.inFront = !lean.leaving && lean.t > 0.9;
    lean.t = THREE.MathUtils.clamp(lean.t + (lean.leaving ? -dt : dt) / LEAN_SECONDS, 0, 1);
    if (lean.leaving && lean.t <= 0) { lean = null; return; }
    base.position.copy(camera.position);
    base.quaternion.copy(camera.quaternion);
    base.near = camera.near;
    overridden = true;
    const { monitor } = lean.on, { width, height } = monitor.size, k = lean.t * lean.t * (3 - 2 * lean.t);
    monitor.centre(v); monitor.normal(n);
    // Far enough back that all of it fits, with room for the bar above it.
    const half = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2), view = canvas.getBoundingClientRect();
    const room = Math.max(0.6, 1 - 110 / Math.max(200, view.height));
    const back = Math.max(height / 2 / (half * room), width / 2 / (half * camera.aspect * 0.96));
    goal.copy(v).addScaledVector(n, back);
    goal.y += back * half * (1 - room) * 0.5;
    turned.setFromRotationMatrix(upright.lookAt(n, new THREE.Vector3(), UP));
    camera.position.lerp(goal, k);
    camera.quaternion.slerp(turned, k);
    // Whatever stands right in front of the screen, a wall or a shoulder, is not in the way.
    if (k > 0.6) { camera.near = Math.max(base.near, (back - 0.012) * ((k - 0.6) / 0.4)); camera.updateProjectionMatrix(); }
    camera.updateMatrixWorld();
  }

  // ── Mouse and keyboard ────────────────────────────────────────────────────

  const ray = new THREE.Raycaster();
  function aim(e: { clientX: number; clientY: number }): THREE.Raycaster {
    const r = canvas.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    return ray;
  }
  const spotOn = (s: Shown, e: { clientX: number; clientY: number }) => {
    const uv = aim(e).intersectObject(s.monitor.face, false)[0]?.uv;
    return uv ? { x: Math.round(uv.x * WIDE), y: Math.round((1 - uv.y) * HIGH) } : null;
  };
  const modifiers = (e: MouseEvent | KeyboardEvent) => Number(e.altKey) + 2 * Number(e.ctrlKey) + 4 * Number(e.metaKey) + 8 * Number(e.shiftKey);
  const input = (s: Shown, what: string, more: Record<string, unknown>) => { if (s.info.kind === 'page') link.send({ type: 'input', id: s.info.id, what, ...more }); };
  const BUTTONS = ['left', 'middle', 'right'];
  let pressed = 0, clicks = 0, lastPress = { at: 0, x: 0, y: 0 }, lastSpot = { x: 0, y: 0 }, move: PointerEvent | null = null;
  let down: { x: number; y: number; s: Shown } | null = null;

  const stop = (e: Event) => { e.stopImmediatePropagation(); if (e.cancelable) e.preventDefault(); };
  const using = () => (lean && !lean.leaving ? lean.on : null);
  const free = () => !d.isXR() && !document.pointerLockElement;

  function pointing(e: MouseEvent): Shown | null {
    // The quick question first: is there a screen at all? Then the exact one: is anything in front of it?
    const planes = [...shown.values()].filter((s) => s.settled).map((s) => s.monitor.face);
    if (!planes.length || !aim(e).intersectObjects(planes, false).length) return null;
    return fromPick(living.area.pick(e.clientX, e.clientY));
  }
  const fromPick = (pick: Pick | null) => (pick?.kind === 'thing' ? shown.get(pick.thing.id) ?? null : null);

  window.addEventListener('pointerdown', (e) => {
    if (e.target !== canvas) return;
    if (moving) { stop(e); if (e.button === 0) finishMove(true); return; }
    const s = using();
    if (!s) {
      down = null;
      if (e.button === 0 && living.play.firstPerson && document.pointerLockElement === canvas) {
        const found = reach();
        if (found) { stop(e); stepUp(found); }
      } else if (e.button === 0 && free() && living.area.pointerIsFree()) { const found = pointing(e); if (found) down = { x: e.clientX, y: e.clientY, s: found }; }
      return;
    }
    stop(e);
    (document.activeElement as HTMLElement)?.blur?.();
    const spot = spotOn(s, e);
    if (!spot) { if (e.button === 0) stepBack(); return; }
    clicks = e.timeStamp - lastPress.at < 450 && Math.hypot(e.clientX - lastPress.x, e.clientY - lastPress.y) < 6 ? clicks + 1 : 1;
    lastPress = { at: e.timeStamp, x: e.clientX, y: e.clientY };
    lastSpot = spot;
    pressed = e.buttons & 7;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* already gone */ }
    input(s, 'mousePressed', { ...spot, button: BUTTONS[e.button], clicks, buttons: pressed, modifiers: modifiers(e) });
  }, true);

  window.addEventListener('pointerup', (e) => {
    const s = using();
    if (s && (e.target === canvas || pressed)) {
      stop(e);
      const spot = spotOn(s, e) ?? lastSpot;
      if (pressed) input(s, 'mouseReleased', { ...spot, button: BUTTONS[e.button], clicks, buttons: e.buttons & 7, modifiers: modifiers(e) });
      pressed = e.buttons & 7;
      return;
    }
    const was = down;
    down = null;
    if (was && e.button === 0 && e.target === canvas && Math.hypot(e.clientX - was.x, e.clientY - was.y) < 5 && shown.has(was.s.info.id)) stepUp(was.s);
  }, true);

  window.addEventListener('pointermove', (e) => {
    if (moving) { if (e.target === canvas) moveTo(e); return; }
    if (using()) { if (e.target === canvas || pressed) { e.stopImmediatePropagation(); move = e; } return; }
    if (e.target !== canvas || e.buttons || !free() || !living.area.pointerIsFree()) return;
    const over = pointing(e);
    for (const s of shown.values()) s.monitor.highlighted = s === over;
    if (over) { canvas.style.cursor = 'pointer'; hovering = true; } else if (hovering) { canvas.style.cursor = ''; hovering = false; }
  }, true);
  let hovering = false;

  /** At most one mouse move per picture drawn. */
  function passMove(): void {
    const s = using(), e = move;
    move = null;
    if (!s || !e) return;
    const spot = spotOn(s, e);
    canvas.style.cursor = spot ? 'default' : 'zoom-out';
    if (!spot || (spot.x === lastSpot.x && spot.y === lastSpot.y)) return;
    lastSpot = spot;
    input(s, 'mouseMoved', { ...spot, button: pressed & 1 ? 'left' : 'none', buttons: pressed, modifiers: modifiers(e) });
  }

  window.addEventListener('wheel', (e) => {
    if (e.target !== canvas) return;
    if (moving) { stop(e); moving.yaw += Math.sign(e.deltaY || e.deltaX) * (Math.PI / 12); applyMove(); return; }
    const s = using();
    if (!s) return;
    stop(e);
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? HIGH : 1;
    if (s.info.kind === 'page') input(s, 'mouseWheel', { ...(spotOn(s, e) ?? lastSpot), dx: e.deltaX * unit, dy: e.deltaY * unit, modifiers: modifiers(e) });
    else s.monitor.scroll((e.deltaY * unit) / 34);
  }, { capture: true, passive: false });

  for (const kind of ['mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'auxclick']) {
    window.addEventListener(kind, (e) => { if (e.target === canvas && (lean || moving)) stop(e); }, true);
  }

  window.addEventListener('keydown', (e) => {
    if (moving && e.key === 'Escape') { stop(e); finishMove(false); return; }
    const s = using();
    if (!s) {
      if (e.code === 'KeyE' && !e.repeat && living.play.firstPerson && document.pointerLockElement === canvas && !e.ctrlKey && !e.metaKey) { const found = reach(); if (found) { stop(e); stepUp(found); } }
      return;
    }
    if (typing(e.target) || document.querySelector('.modal-backdrop.open')) return;
    if (e.key === 'Escape' && !e.shiftKey) { stop(e); stepBack(); return; }
    if (s.info.kind !== 'page') {
      const by: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: 24, PageUp: -24, Home: -1e6, End: 1e6 };
      if (by[e.key]) s.monitor.scroll(by[e.key]);
      if (!e.ctrlKey && !e.metaKey) stop(e); else e.stopImmediatePropagation();
      return;
    }
    e.stopImmediatePropagation();
    const command = e.ctrlKey || e.metaKey;
    if (/^F\d+$/.test(e.key) || (command && /^[vrtnwl]$/i.test(e.key))) return; // the user's own browser: paste, reload, tabs
    e.preventDefault();
    input(s, 'keyDown', { key: e.key, code: e.code, number: e.keyCode, modifiers: modifiers(e), text: command ? '' : e.key === 'Enter' ? '\r' : [...e.key].length === 1 ? e.key : '' });
  }, true);
  window.addEventListener('keyup', (e) => {
    const s = using();
    if (!s || typing(e.target)) return;
    stop(e);
    input(s, 'keyUp', { key: e.key, code: e.code, number: e.keyCode, modifiers: modifiers(e) });
  }, true);
  window.addEventListener('paste', (e) => {
    const s = using(), text = e.clipboardData?.getData('text/plain');
    if (!s || typing(e.target) || !text) return;
    stop(e);
    input(s, 'text', { text });
  }, true);

  /** The screen in front of someone walking around, if it is close enough. */
  function reach(): Shown | null {
    const pick = living.area.pickCentre() as Pick | null, s = fromPick(pick);
    return s && pick!.point.distanceTo(camera.position) < 5 ? s : null;
  }

  // ── Moving one ────────────────────────────────────────────────────────────

  let moving: { s: Shown; from: Place; spot: THREE.Vector3; yaw: number; desk: boolean; mount: boolean } | null = null;
  function startMove(s: Shown): void {
    stepBack();
    const from = s.monitor.place!;
    moving = { s, from, spot: new THREE.Vector3(...from.position), yaw: from.yaw, desk: Boolean(from.desk), mount: Boolean(from.mount) };
    s.monitor.highlighted = true;
    ui.addNotification('Click where it should stand. Scroll to turn it, Esc to leave it where it was.');
  }
  function moveTo(e: PointerEvent): void {
    if (!moving) return;
    const { monitor } = moving.s;
    monitor.group.visible = false;
    const pick = living.area.pick(e.clientX, e.clientY) as Pick | null;
    monitor.group.visible = true;
    if (!pick || pick.kind === 'agent') return;
    const thing = pick.kind === 'thing' ? pick.thing as Thing : null, top = thing ? thing.position[1] + thing.size[1] : 0;
    // On a table it stands on the table, on its small foot.
    moving.desk = Boolean(thing && !shown.has(thing.id) && /table|desk|counter/.test(`${thing.kind} ${thing.name}`) && pick.point.y > top - 0.15);
    const ground = moving.desk ? pick.point.y : living.map?.groundAt(pick.point.x, pick.point.z) ?? (living.map ? null : pick.point.y);
    if (ground == null) return;
    moving.mount = false;
    moving.spot.set(pick.point.x, ground, pick.point.z);
    applyMove();
  }
  function applyMove(): void {
    // Still on the scene's own monitor: there is nothing to turn until it is taken off.
    if (!moving || moving.mount) return;
    const { s, spot, yaw, desk, from } = moving;
    const width = desk === Boolean(from.desk) && !from.mount ? from.width : desk ? 0.62 : FLOOR_WIDTH;
    s.monitor.put({ position: [spot.x, spot.y, spot.z], yaw, width, desk, scene: sceneName() });
  }
  function finishMove(keep: boolean): void {
    if (!moving) return;
    const { s, from } = moving;
    moving = null;
    s.monitor.highlighted = false;
    put(s, keep ? s.monitor.place! : from, keep ? 'user' : null);
  }
  function resize(s: Shown, by: number): void {
    const p = s.monitor.place!, sizes = p.desk ? [0.45, 0.62, 0.8, 1] : SIZES.slice(1);
    const at = sizes.reduce((best, w, i) => (Math.abs(w - p.width) < Math.abs(sizes[best] - p.width) ? i : best), 0);
    put(s, { ...p, width: sizes[THREE.MathUtils.clamp(at + by, 0, sizes.length - 1)] }, 'user');
  }

  // ── Adding and closing ────────────────────────────────────────────────────

  let dialog: NewScreen | null = null;
  function open(source: string, spot: THREE.Vector3 | null = null, title = ''): number {
    spotForNext = spot;
    const ask = ++asks;
    if (!link.send({ type: 'open', source, title, ask, beside: 'user' })) { spotForNext = null; return -1; }
    return ask;
  }

  function askNew(spot: THREE.Vector3 | null = null, display: Thing | null = null): void {
    dialog?.close();
    if (display) spot = new THREE.Vector3(...display.screen!.position);
    dialog = askForScreen({
      agent: d.agentName(), folder: () => folder, online: () => link.online,
      open: (source) => { displayForNext = display; return open(source, spot); }, files: () => link.send({ type: 'files' }),
      share: () => void share(spot, display), closed: () => { dialog = null; },
    });
  }

  /** One of the user's own windows. It stays in this browser; the agent sees it only by looking. */
  async function share(spot: THREE.Vector3 | null, display: Thing | null = null): Promise<void> {
    if (!navigator.mediaDevices?.getDisplayMedia) { ui.addNotification('This browser cannot share a window here.'); return; }
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 24 }, audio: false }); } catch { return; } // changed their mind
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    try { await video.play(); } catch { /* starts with the next picture */ }
    const s = add({ id: `window-${++windows}`, kind: 'window', source: '', title: 'Your window', beside: 'user', by: 'user', place: null, problem: '' });
    s.stream = stream;
    spotForNext = spot;
    displayForNext = display;
    s.monitor.video(video);
    stream.getVideoTracks()[0]?.addEventListener('ended', () => { if (shown.has(s.info.id)) remove(s); });
    settleAll();
    d.changed();
  }

  function close(s: Shown): void {
    if (s.info.kind === 'window') remove(s);
    else if (!link.send({ type: 'close', id: s.info.id })) ui.addNotification(`${d.agentName()} is not connected right now.`);
  }

  const bar = new LeanBar({
    go: (url) => { const s = using(); if (s) link.send({ type: 'go', id: s.info.id, url }); },
    step: (step) => { const s = using(); if (s) link.send({ type: 'go', id: s.info.id, step }); },
    close: () => { const s = using(); if (s) close(s); },
    back: () => stepBack(),
  });

  /** What can be done with whatever was right-clicked, where screens have a say in it. */
  function menu(pick: Pick): { only?: boolean; items: MenuItem[] } | null {
    const name = d.agentName();
    if (pick.kind === 'agent') return link.online ? { items: [{ label: `Show what ${name} is working on`, run: () => { const s = [...shown.values()].find((x) => x.info.kind === 'work'); if (s) stepUp(s); else open('work'); } }] } : null;
    if (pick.kind === 'spot') return { items: [{ label: 'Put a screen here…', run: () => askNew(pick.point.clone()) }] };
    const s = fromPick(pick);
    if (!s) return pick.kind === 'thing' && pick.thing.screen ? { items: [{ label: `Show something on the ${pick.thing.name}…`, run: () => askNew(null, pick.thing as Thing) }] } : null;
    return {
      only: true,
      items: [
        { label: 'Step up to it', hint: 'click', run: () => stepUp(s) },
        { label: `Send ${name} to look at it`, run: () => void living.orders.directed(`look at ${s.info.id}`, living.orders.approach(pick.thing)).then((r: any) => { if (r.ok) d.say(`Take a look at the screen in front of you (${s.info.id}). What do you make of it?`); }) },
        { separator: true, label: '' },
        ...(living.play.firstPerson ? [] : [{ label: 'Move it…', run: () => setTimeout(() => startMove(s)) }]),
        ...(s.monitor.place?.mount ? [] : [{ label: 'Larger', run: () => resize(s, 1) }, { label: 'Smaller', run: () => resize(s, -1) }]),
        { separator: true, label: '' },
        { label: s.info.kind === 'window' ? 'Stop showing it' : 'Close it', run: () => close(s) },
      ],
    };
  }

  return {
    menu, askNew, before, after(dt: number, now: number) { after(dt, now); passMove(); }, stepBack,
    follow: (agent: string) => link.follow(agent),
    get online() { return link.online; },
    /** The agent has been at a screen in the last minute, or the user is at one. */
    get busy() { return Boolean(using()) || (attended > 0 && performance.now() - attended < 60_000); },
    /** The agent's commands and files already show on a screen. */
    get showsWork() { return [...shown.values()].some((s) => s.info.kind === 'work'); },
    get leaning(): string | null { return using()?.info.id ?? null; },
    things,
    objects: () => [...shown.values()].filter((s) => s.settled).map((s) => s.monitor.group),
    list: () => [...shown.values()].map((s) => ({ id: s.info.id, title: s.info.title, kind: s.info.kind })),
    show(id: string) { const s = shown.get(id); if (s) stepUp(s); },
    /** The map is new: nothing walks through the screens on it either. */
    mapped: () => block(),
    freshen,
  };
}
