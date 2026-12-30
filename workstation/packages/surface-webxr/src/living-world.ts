import * as THREE from 'three';
import { adjusted, AgentView, halfWide, REST_PITCH, toward, wrap } from './agent-view.js';
import { AgentSight, pictureThroughEyes, type Thing } from './agent-sight.js';
import { AgentOrders, type OrderResult } from './agent-orders.js';
import { LifeCamera } from './life-camera.js';
import { PlayArea, type MenuItem, type Pick } from './play-area.js';
import { PlayMode } from './play-mode.js';
import { WorldMap } from './world-map.js';

/**
 * Ties the scene, the agent's body and its mind together: a map of the place, what the agent
 * sees in it, the orders it can carry out, and the user's ways in (overhead camera, menus, play mode).
 */

const PICTURES_KEY = 'ws:agent-pictures';
const POINTED = 'pointed-spot';

export interface LivingWorldDeps {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  controls: any;
  avatar: any;
  sceneObjects: any;
  workspaceEnv: any;
  ui: any;
  isAgentPresent: () => boolean;
  isXR: () => boolean;
  toolIsSelect: () => boolean;
  agentName: () => string;
  gesture: (name: string) => void;
  /** Send the user's words to the agent. */
  say: (text: string) => void;
  /** Things drawn for the user that an agent's eyes should not see. */
  overlays: () => Array<THREE.Object3D | null | undefined>;
  saveNow: () => void;
  onAgentMoved: () => void;
  resize: () => void;
  /** The screens standing in the scene. */
  screens: { things: () => Thing[]; objects: () => THREE.Object3D[]; menu: (pick: Pick) => { only?: boolean; items: MenuItem[] } | null; mapped: () => void; leaning: () => string | null;
    /** Screens in the agent's view show what is on them now. */
    freshen: (eye: THREE.Vector3, ahead: THREE.Vector3) => Promise<void> };
}

export function createLivingWorld(d: LivingWorldDeps) {
  const { scene, camera, renderer, controls, avatar, workspaceEnv } = d;
  let map: WorldMap | null = null;
  let mappedFor: unknown = null;
  let mapping = false, mapJob = 0;
  let pointed: { pick: Pick; at: number } | null = null;
  let pictures = true;
  try { pictures = localStorage.getItem(PICTURES_KEY) !== 'false'; } catch { /* private mode */ }

  const feet = () => (d.isAgentPresent() ? avatar.getGroup()?.position ?? null : null) as THREE.Vector3 | null;
  const present = () => d.isXR() || Boolean(play?.eye);
  let play: PlayMode | null = null;

  /** Named scenery, plus whatever has been put in the scene since. */
  const box = new THREE.Box3();
  let edited = (list: Thing[]) => list;
  function things(): Thing[] {
    const list: Thing[] = [...edited(workspaceEnv.info?.things ?? [])];
    if (!list.length) for (const a of workspaceEnv.anchors ?? []) list.push({ id: a.name, name: a.label ?? a.name, kind: 'place', position: a.position, size: [0.6, 1, 0.6] });
    for (const { id, name, object } of d.sceneObjects.describe()) {
      box.setFromObject(object);
      if (box.isEmpty()) continue;
      const size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
      list.push({ id, name, kind: 'object', position: [c.x, box.min.y, c.z], size: [size.x, size.y, size.z] });
    }
    return [...list, ...d.screens.things()];
  }

  const sight = new AgentSight({
    things,
    areas: () => workspaceEnv.info?.areas ?? [],
    setting: () => workspaceEnv.info?.setting ?? workspaceEnv.info?.name ?? '',
    map: () => map,
    body: () => { const p = feet(); return p && { position: p, yaw: avatar.getGroup().rotation.y, seat: orders.seatName }; },
    user: () => ({ position: camera.position, present: present() }),
  });
  const orders: AgentOrders = new AgentOrders(avatar, sight, () => map);

  /** Where the user is on the ground: their feet when in the scene, otherwise just in front of the camera. */
  function userGround(): THREE.Vector3 {
    if (play?.eye) return play.feet.clone();
    const floor = feet()?.y ?? 0;
    const p = camera.position.clone();
    if (!d.isXR()) p.addScaledVector(camera.getWorldDirection(new THREE.Vector3()).setY(0).normalize(), 1.6);
    p.y = map?.groundAt(p.x, p.z) ?? floor;
    return p;
  }

  /** Come to a comfortable talking distance and face the user. */
  async function comeToUser(speed: 'walk' | 'fast' = 'walk'): Promise<OrderResult> {
    const here = feet();
    if (!here) return { ok: false, detail: 'there is no body in the scene' };
    const goal = userGround(), away = here.clone().sub(goal).setY(0);
    const distance = away.length();
    if (present() && distance < 1.5 && !orders.seatName) { avatar.faceToward(camera.position); return { ok: true, detail: 'already with the user' }; }
    if (present() && distance > 0.01) goal.addScaledVector(away.normalize(), 1.15);
    const r = await orders.walkTo(goal, speed);
    if (r.ok) { avatar.faceToward(camera.position); return { ok: true, detail: 'came to the user' }; }
    return r;
  }

  const area = new PlayArea({
    canvas: renderer.domElement, camera, scene,
    environment: () => workspaceEnv.modelRoot ?? scene,
    spawned: () => [...d.sceneObjects.describe().map((o: any) => o.object), ...d.screens.objects()],
    extra: d.screens.menu,
    body: () => (feet() ? { group: avatar.getGroup(), height: avatar.getVisualHeight() } : null),
    agentName: d.agentName, sight, orders, map: () => map,
    tell: (text, about) => { pointed = about ? { pick: about, at: Date.now() } : null; d.say(text); },
    gesture: d.gesture,
    follow: () => { if (play?.firstPerson) play.setView(false); life.follow(); },
    teleport: (p) => {
      const at = map?.nearest(p, 1.5, 0.15) ?? p;
      orders.stop();
      avatar.moveTo(new THREE.Vector3(at.x, at.y, at.z));
      d.onAgentMoved();
    },
    focusCamera: (p) => { if (!play?.firstPerson) life.focus(p); },
    faceToward: (p) => avatar.faceToward(p),
    comeHere: () => comeToUser(),
    notify: (t) => d.ui.addNotification(t),
    active: () => d.toolIsSelect() && !d.isXR(),
  });

  const life = new LifeCamera(camera, controls, feet, () => map, () => !d.isXR() && !play?.firstPerson && controls.enabled);

  play = new PlayMode({
    camera, controls, canvas: renderer.domElement, area, map: () => map, agent: feet,
    snapshot: () => {
      d.saveNow();
      const group = avatar.getGroup() as THREE.Group | null;
      const was = {
        position: camera.position.clone(), target: controls.target.clone(), following: life.following,
        agent: group && { position: group.position.clone(), yaw: group.rotation.y, seat: orders.seatThing },
        objects: d.sceneObjects.getSavedState(),
      };
      return () => {
        orders.stop();
        if (was.agent && group) {
          avatar.moveTo(was.agent.position);
          group.rotation.set(0, was.agent.yaw, 0);
          if (was.agent.seat) orders.takeSeat(was.agent.seat);
        }
        if (JSON.stringify(d.sceneObjects.getSavedState()) !== JSON.stringify(was.objects)) {
          d.sceneObjects.clearAll();
          d.sceneObjects.loadSavedState(was.objects, was.agent?.position ?? new THREE.Vector3());
        }
        camera.position.copy(was.position);
        controls.target.copy(was.target);
        controls.update();
        life.following = false;
      };
    },
    say: d.say,
    onChange: () => { },
    resize: d.resize,
    clear: (target, position) => life.clear(target, position),
  });

  /** `keep`: the scene was only edited, so the old map serves until the new one is ready. */
  let reseat: string | null = null;
  async function remap(keep = false): Promise<void> {
    const start = feet(), root = workspaceEnv.modelRoot, job = ++mapJob;
    mappedFor = workspaceEnv.info;
    if (!keep) { map = null; avatar.setTerrain(null); }
    if (!start || !root) return;
    mapping = true;
    try {
      const spawn = workspaceEnv.info?.spawn?.agent?.position;
      const centre = spawn ? new THREE.Vector3(...spawn) : start.clone();
      const made = await WorldMap.build(root, { center: centre });
      if (mappedFor !== workspaceEnv.info || job !== mapJob) return;
      map = made;
      avatar.setTerrain(map);
      d.screens.mapped();
    } catch (e) {
      console.warn('[world] could not map the scene; agents will walk in straight lines', e);
    } finally { if (job === mapJob) mapping = false; }
  }

  function eyePoint(): THREE.Vector3 | null {
    const p = feet();
    if (!p) return null;
    const eye = avatar.getHeadPosition(new THREE.Vector3());
    if (!Number.isFinite(eye.x) || eye.distanceTo(p) > 3) eye.copy(p).add(new THREE.Vector3(0, 1.6, 0));
    return eye;
  }
  const view = new AgentView(() => { const p = feet(); return p && { position: p, yaw: avatar.getGroup().rotation.y }; }, eyePoint);

  /** What it sees, in words: along its own view when it chose one. */
  function seen(exact = view.chosen): Record<string, unknown> | null {
    const eye = exact ? eyePoint() : null;
    if (!eye) return sight.look();
    const v = view.current;
    const found = sight.look(wrap(v.yaw - avatar.getGroup().rotation.y), { eye, pitch: v.pitch, half: halfWide(v.zoom) });
    return found && { ...found, looking: view.describe() };
  }

  async function eyes(): Promise<string | null> {
    const from = pictures && !d.isXR() ? eyePoint() : null;
    if (from) {
      const { yaw, pitch } = view.current;
      await d.screens?.freshen(from, new THREE.Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)));
    }
    return picture();
  }

  function picture(): string | null {
    const eye = eyePoint();
    if (!eye || !pictures || d.isXR()) return null;
    try {
      return pictureThroughEyes({ renderer, scene, camera, eye, ...view.current, hide: [avatar.getGroup(), ...d.overlays()] });
    } catch (e) { console.warn('[world] picture failed', e); return null; }
  }

  function pointedContext() {
    if (!pointed || Date.now() - pointed.at > 120_000) return undefined;
    const { pick } = pointed, here = feet();
    const meters = here ? Math.round(Math.hypot(pick.point.x - here.x, pick.point.z - here.z) * 10) / 10 : undefined;
    return pick.kind === 'thing'
      ? { id: pick.thing.id, name: pick.thing.name, meters }
      : { id: POINTED, where: sight.describeSpot(pick.point), meters };
  }

  /** What goes to the mind along with something the user said. */
  function context(withPicture: boolean): Record<string, unknown> {
    if (!feet()) return {};
    const directions = orders.recentDirections();
    const view = withPicture ? picture() : null; // at once: the user's words do not wait for it
    return {
      sight: seen(),
      ...(directions.length ? { userDirected: directions } : {}),
      ...(d.screens.leaning() ? { userIsUsingScreen: d.screens.leaning() } : {}),
      ...(pointedContext() ? { userPointedAt: pointedContext() } : {}),
      ...(view ? { view } : {}),
    };
  }

  const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const TURNS: Record<string, number> = { ahead: 0, left: Math.PI / 2, right: -Math.PI / 2, behind: Math.PI };

  /** Carry out something the agent's own mind decided to do, and report how it went. */
  async function perform(msg: any): Promise<Record<string, unknown>> {
    const here = feet();
    if (!here) return { ok: false, detail: 'there is no body in the scene' };
    const target = String(msg.target ?? '').trim();
    const report = async (r: OrderResult, picture = false) => ({ ...r, sight: seen(), ...(picture ? { image: await eyes() ?? undefined } : {}) });
    const missing = () => ({ ok: false, detail: `nothing called "${target}" is nearby`, sight: seen() });
    const isPointed = target === POINTED || /^(here|there|that spot|this spot)$/i.test(target);
    const thing = () => (pointed?.pick.kind === 'thing' && (isPointed || /^(it|that|this)$/i.test(target)) ? pointed.pick.thing : sight.find(target, here));
    switch (msg.type) {
      case 'action:walk_to': {
        const speed = msg.speed === 'fast' ? 'fast' : 'walk';
        if (/^(user|me|you|the user)$/i.test(target)) return report(await comeToUser(speed), true);
        if (isPointed && pointed?.pick.kind === 'spot') return report(await orders.walkTo(pointed.pick.point, speed), true);
        const t = thing();
        return t ? report(await orders.approach(t, speed), true) : missing();
      }
      case 'action:sit_on': {
        const wanted = target ? thing() : null;
        const seats = things().filter((t) => t.seat).sort((a, b) => Math.hypot(a.position[0] - here.x, a.position[2] - here.z) - Math.hypot(b.position[0] - here.x, b.position[2] - here.z));
        // "Sit at that table" means the chair next to it.
        const beside = wanted && !wanted.seat ? seats.find((s) => Math.hypot(s.position[0] - wanted.position[0], s.position[2] - wanted.position[2]) < 1.6) : null;
        const seat = wanted?.seat ? wanted : beside ?? (target ? null : seats[0]);
        return seat ? report(await orders.sitOn(seat), true) : wanted ? { ok: false, detail: `there is nowhere to sit at the ${wanted.name}` } : missing();
      }
      case 'action:stand': return report(orders.stand());
      case 'action:interact': {
        const t = thing();
        return t ? report(await orders.interact(t, String(msg.motion || 'A person reaches forward with their right hand.'), Math.min(8, Number(msg.seconds) || 3)), true) : missing();
      }
      case 'action:look_around': {
        const direction = target.toLowerCase(), group = avatar.getGroup();
        if (direction === 'around') {
          const all = Object.fromEntries(Object.entries(TURNS).map(([k, a]) => [k, (sight.look(a) as any)?.inView ?? []]));
          return { ok: true, detail: 'looked all the way around', directions: all, image: await eyes() ?? undefined };
        }
        // Where to start from: a direction, something to look at, or wherever it looks already.
        const fine = Number(msg.turn) || Number(msg.tilt) || Number(msg.zoom), onward = !direction && Boolean(fine);
        let from = onward ? view.current : { yaw: group.rotation.y, pitch: REST_PITCH, zoom: 1 }, name = onward ? view.name : '';
        let point: (() => THREE.Vector3 | null) | null = null;
        if (direction in TURNS) from.yaw = wrap(from.yaw + TURNS[direction]);
        else if (direction === 'up' || direction === 'down') from.pitch = direction === 'up' ? 0.7 : -0.8;
        else if (direction) {
          const user = /^(user|me|you|the user)$/.test(direction), t = user ? null : thing();
          if (!user && !t) return missing();
          name = user ? 'the user' : t!.name;
          point = user ? () => camera.position.clone() : () => {
            const now = things().find((x) => x.id === t!.id);
            return now ? new THREE.Vector3(...(now.screen?.position ?? [now.position[0], now.position[1] + now.size[1] / 2, now.position[2]])) : null;
          };
          const aim = point(), eye = eyePoint();
          if (aim && eye) from = { ...toward(eye, aim), zoom: 1 };
        }
        const wanted = adjusted(from, msg, onward);
        // Past what a neck does, the body turns along. Seated, only the head turns.
        const beside = wrap(wanted.yaw - group.rotation.y), wide = Math.abs(beside);
        if (wide > 0.75 && !orders.seatName) {
          avatar.faceToward(new THREE.Vector3(here.x + Math.sin(wanted.yaw) * 4, here.y + 1.5, here.z + Math.cos(wanted.yaw) * 4));
          await settle(350 + wide * 260);
        }
        if (/^ahead$/.test(direction) && !fine) view.release();
        else view.hold(wanted, name, point);
        return { ok: true, detail: `looking ${name ? `at ${name === 'the user' ? name : `the ${name}`}` : direction || 'there'}`, sight: seen(true), image: await eyes() ?? undefined };
      }
      default: return { ok: false, detail: `unknown action ${msg.type}` };
    }
  }

  return {
    sight, orders, area, life, play, context, perform, userGround, comeToUser, view,
    /** What it sees now, in words, and the way it looks. */
    sees: () => seen(true),
    things, body: feet,
    remap: () => (map || mapping ? remap(true) : undefined),
    /** Edits to the scenery change what there is to see and sit on. */
    setEditedThings: (fn: typeof edited) => { edited = fn; },
    get map() { return map; },
    /** The seat the agent is on (or about to be put back on), to be saved with the scene. */
    get seatId(): string | null { return orders.seatThing?.id ?? reseat; },
    /** Back on the seat it was on, once the scene is there. */
    resit(id?: string) { reseat = id ?? null; },
    get mapping() { return mapping; },
    get paused() { return play!.paused; },
    get playing() { return play!.playing; },
    get pictures() { return pictures; },
    set pictures(on: boolean) { pictures = on; try { localStorage.setItem(PICTURES_KEY, String(on)); } catch { /* private mode */ } },
    /** Walk relative to where the body faces: "left", "away" and so on. */
    async step(way: string): Promise<OrderResult> {
      const p = feet();
      if (!p) return { ok: false, detail: 'there is no body in the scene' };
      const angle = ({ forward: 0, left: Math.PI / 2, right: -Math.PI / 2, away: Math.PI, random: Math.random() * Math.PI * 2 } as any)[way] ?? 0;
      const yaw = avatar.getGroup().rotation.y + angle;
      return orders.walkTo(new THREE.Vector3(p.x + Math.sin(yaw) * 1.8, p.y, p.z + Math.cos(yaw) * 1.8), 'walk', 1.5);
    },
    update(dt: number) {
      if (reseat && feet() && workspaceEnv.info && !workspaceEnv.loading) {
        const seat = things().find((t) => t.id === reseat), here = feet()!;
        reseat = null;
        if (seat?.seat && Math.hypot(seat.position[0] - here.x, seat.position[2] - here.z) < 1) orders.takeSeat(seat);
      }
      if (!mapping && d.isAgentPresent() && !workspaceEnv.loading && mappedFor !== workspaceEnv.info) void remap();
      life.update(dt);
      play!.update(dt);
      area.update(dt, !d.isXR());
    },
  };
}
