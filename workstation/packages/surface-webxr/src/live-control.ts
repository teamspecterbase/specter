// @ts-nocheck
import { PANELS } from './panels.js';
import * as THREE from 'three';
import { ADD_KINDS, ENV_KEYS, LIGHT_KEYS, LiveEdits, MATERIAL_KEYS, describeMaterial, emptyDoc, type Doc, type Item } from './live-edits.js';

/**
 * Carries out commands sent by `specter live`, so that a coding agent can work in the editor
 * while someone is using it. Nothing here moves the user's camera, focus or selection unless
 * the command is about exactly that.
 */

const r2 = (n: number) => Math.round(n * 100) / 100;
const vec = (v: any) => [r2(v.x), r2(v.y), r2(v.z)];
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v));
class Problem extends Error { constructor(message: string, public hint?: string, public extra?: any) { super(message); } }
const KEEP = 'ws:live-reload';
const COLOR_WORDS = /^(#[0-9a-f]{3,8}|[a-z]+|rgb\(.*\)|hsl\(.*\))$/i;
const AsyncFunction = Object.getPrototypeOf(async function () { }).constructor;

export interface LiveDeps {
  scene: THREE.Scene; camera: THREE.PerspectiveCamera; renderer: THREE.WebGLRenderer; controls: any;
  avatar: any; living: any; env: any; sceneObjects: any; ui: any; connection: any; workstation: any;
  agentName: () => string; agentSlug: () => string;
  gesture: (name: string) => void; say: (text: string) => void;
  overlays: () => any[]; saveNow: () => void;
}

export function createLiveControl(d: LiveDeps) {
  const { scene, camera, renderer, controls, avatar, living, env } = d;
  const canvas = renderer.domElement;
  const edits = new LiveEdits(scene, renderer, env);
  let css = '';
  const past: any[] = [], future: any[] = [];
  let lastTarget = '';
  let attachedFor: any = null, attaching: Promise<void> = Promise.resolve();
  const loaded = new Map<string, Doc>();
  let isReady = () => { };
  /** The first scene, with its saved edits, is in place. */
  const ready = Promise.race([new Promise<void>((ok) => { isReady = ok; }), new Promise<void>((ok) => setTimeout(ok, 45000))]);
  const mouse = { x: -1, y: -1, over: false };
  canvas.addEventListener('pointermove', (e) => { mouse.x = e.clientX; mouse.y = e.clientY; mouse.over = true; });
  canvas.addEventListener('pointerleave', () => { mouse.over = false; });
  const styleEl = document.head.appendChild(Object.assign(document.createElement('style'), { id: 'live-css' }));
  const frames = new Map<string, Set<(dt: number) => void>>();
  const mods = new Map<string, { code: string; stop?: () => void; error?: string }>();
  const errors: string[] = [];
  let build: string | null = null;
  const noteError = (t: string) => { errors.push(`${new Date().toLocaleTimeString()} ${t}`.slice(0, 500)); if (errors.length > 30) errors.shift(); event('error', { text: t.slice(0, 500) }); };
  window.addEventListener('error', (e) => noteError(e.message));
  window.addEventListener('unhandledrejection', (e) => noteError(String(e.reason?.message ?? e.reason)));

  const send = (msg: any) => d.connection.send(msg);
  const event = (kind: string, data: any = {}) => send({ type: 'live:event', kind, ...data });

  let remapTimer: any;
  edits.onShapeChange = () => { clearTimeout(remapTimer); remapTimer = setTimeout(() => living.remap(), 700); };
  living.setEditedThings((list: any[]) => edits.things(list));

  // ── Which scene, and what is saved for it ─────────────────────────────────
  function sceneLoaded(): void {
    if (attachedFor === env.info) return;
    attachedFor = env.info;
    past.length = future.length = 0;
    edits.attach();
    const doc = loaded.get(env.slug);
    if (doc) attaching = edits.apply({ ...emptyDoc(), ...doc }).catch((e) => noteError(`saved edits: ${e.message}`));
    else send({ type: 'live:load', env: env.slug });
  }
  function onServer(msg: any): void {
    if (msg.type === 'live:request') void answer(msg);
    // The app was updated or restarted under this page: move to the version that is running now.
    if (msg.type === 'live:build') {
      if (build && msg.build && build !== msg.build && !renderer.xr.isPresenting) commands.reload([], {}, {}, '');
      build ??= msg.build;
    }
    if (msg.type === 'live:doc') {
      loaded.set(msg.env, msg.doc ?? emptyDoc());
      if (msg.css != null) setCss(msg.css);
      if (msg.env === env.slug && attachedFor === env.info) { attaching = edits.apply({ ...emptyDoc(), ...msg.doc }).catch((e) => noteError(`saved edits: ${e.message}`)); void attaching.then(isReady); }
    }
    if (msg.type === 'live:mods') for (const m of msg.mods ?? []) if (mods.get(m.name)?.code !== m.code) void startMod(m.name, m.code);
  }
  function save(): void {
    loaded.set(env.slug, copy(edits.doc));
    send({ type: 'live:save', env: env.slug, doc: edits.doc, css });
  }
  const setCss = (text: string) => { css = text; styleEl.textContent = text; };

  // ── Changing things, with a way back ──────────────────────────────────────
  const state = () => ({ doc: copy(edits.doc), css });
  async function restore(s: any) { await edits.apply(s.doc); if (s.css !== css) setCss(s.css); }
  let batch: { before: any; label: string } | null = null;
  async function change(label: string, by: string, fn: (doc: Doc) => void): Promise<void> {
    const before = state(), next = copy(edits.doc);
    fn(next);
    try { await edits.apply(next); }
    catch (e) { await restore(before).catch(() => { }); throw e; }
    if (batch) return;
    remember(before, label, by);
  }
  function remember(before: any, label: string, by: string) {
    past.push({ before, after: state(), label, by, at: Date.now() });
    if (past.length > 200) past.shift();
    future.length = 0;
    save();
    d.workstation.note(`${by ? `${by}: ` : ''}${label}`);
    event('edit', { label, by });
  }
  async function undo(n = 1): Promise<string[]> {
    const done: string[] = [];
    while (n-- > 0 && past.length) { const h = past.pop(); await restore(h.before); future.push(h); done.push(h.label); }
    if (done.length) { save(); event('undo', { labels: done }); }
    return done;
  }
  async function redo(n = 1): Promise<string[]> {
    const done: string[] = [];
    while (n-- > 0 && future.length) { const h = future.pop(); await restore(h.after); past.push(h); done.push(h.label); }
    if (done.length) { save(); event('redo', { labels: done }); }
    return done;
  }

  // ── Finding things ────────────────────────────────────────────────────────
  const things = () => living.things();
  const kindOf = (id: string): string => (id.startsWith('material:') ? 'material' : id.startsWith('light:') ? 'light' : id.startsWith('mesh:') ? 'mesh' : id.startsWith('object:') ? 'object' : ['agent', 'env', 'camera'].includes(id) ? id : edits.doc.items[id]?.from === 'add' ? 'added' : 'thing');
  const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean).map((w) => (w.length > 3 ? w.replace(/s$/, '') : w));
  const focus = () => pickAt()?.point ?? controls.target;
  function catalogue(): any[] {
    const list = things().map((t: any) => ({ id: t.id, name: t.name, kind: edits.doc.items[t.id]?.from === 'add' ? 'added' : t.kind === 'object' && d.sceneObjects.getObjectIds().includes(t.id) ? 'object' : t.kind, position: t.position, size: t.size, seat: Boolean(t.seat) || undefined, holds: t.on?.length ? t.on : undefined }));
    for (const o of list) if (o.kind === 'object') o.id = `object:${o.id}`;
    for (const [id, item] of Object.entries(edits.doc.items)) if (item.spec?.light && !item.deleted) list.push({ id, name: item.name ?? id, kind: 'added light', position: item.position });
    for (const n of edits.lightNames()) { const l = edits.light(n); list.push({ id: `light:${n}`, name: n.replace(/_/g, ' '), kind: 'light', position: l.isHemisphereLight || l.isAmbientLight ? undefined : l.position.toArray() }); }
    for (const n of edits.materialNames()) list.push({ id: `material:${n}`, name: n.replace(/^LMBR_[0-9a-f]+_/i, '').replace(/_/g, ' '), kind: 'material' });
    if (living.body()) list.push({ id: 'agent', name: d.agentName(), kind: 'agent', position: avatar.getGroup().position.toArray() });
    return list;
  }
  function score(o: any, q: string[]): number {
    const own = words(`${o.name} ${o.id}`), kind = words(o.kind);
    let s = 0;
    for (const w of q) { if (own.includes(w)) s += 3; else if (own.some((x) => x.startsWith(w) || w.startsWith(x) && x.length > 3)) s += 2; else if (kind.includes(w)) s += 1.5; else return 0; }
    return s - own.length * 0.01;
  }
  const away = (o: any, p: any) => (o.position && p ? Math.hypot(o.position[0] - p.x, o.position[1] - p.y, o.position[2] - p.z) : Infinity);
  function search(query: string, near: any = focus()): any[] {
    const q = words(query);
    return catalogue().map((o) => ({ o, s: q.length ? score(o, q) : 1, d: away(o, near) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s > 0.9 ? 1 : a.s - b.s > 0.9 ? -1 : a.d - b.d).map((x) => x.o);
  }
  const frustum = new THREE.Frustum();
  function userSees(o: any): boolean | undefined {
    if (!o.position) return undefined;
    camera.updateMatrixWorld();
    frustum.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const p = new THREE.Vector3(o.position[0], o.position[1] + (o.size?.[1] ?? 0) / 2, o.position[2]);
    return frustum.containsPoint(p) && (living.map?.sees(camera.position, p, Math.max(0.35, Math.max(...(o.size ?? [0.5])) * 0.7)) ?? true);
  }
  const brief = (o: any) => ({ id: o.id, name: o.name, kind: o.kind, ...(o.position ? { position: o.position.map(r2), metersFromAgent: living.body() ? r2(away(o, avatar.getGroup().position)) : undefined, userSees: userSees(o) } : {}), ...(o.size ? { size: o.size.map(r2) } : {}), seat: o.seat ? true : undefined, holds: o.holds });

  const ray = new THREE.Raycaster();
  /** What is at a point of the window (the middle of the view by default). */
  function pickAt(x?: number, y?: number): any {
    const r = canvas.getBoundingClientRect();
    if (x == null) { x = r.left + r.width / 2; y = r.top + r.height / 2; }
    ray.setFromCamera(new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1), camera);
    ray.layers.set(0);
    return hitAlong();
  }
  function hitAlong(): any {
    const roots = [env.modelRoot ?? env.group, ...d.sceneObjects.describe().map((o: any) => o.object), living.body() ? avatar.getGroup() : null].filter(Boolean);
    const hit = ray.intersectObjects(roots, true).find((h) => { for (let o: any = h.object; o; o = o.parent) if (!o.visible) return false; return !h.object.isSprite; });
    if (!hit) return null;
    for (let o: any = hit.object; o; o = o.parent) {
      if (o === avatar.getGroup()) return { id: 'agent', name: d.agentName(), point: hit.point };
      const own = d.sceneObjects.describe().find((x: any) => x.object === o);
      if (own) return { id: `object:${own.id}`, name: own.name, point: hit.point };
    }
    const known = edits.identify(hit.object, hit.instanceId);
    const thing = known.item ? things().find((t: any) => t.id === known.item) : known.part?.thing ? things().find((t: any) => t.id === known.part.thing) : living.sight.thingAt(hit.point);
    return { id: known.item ?? thing?.id ?? known.part?.key, name: thing?.name ?? edits.doc.items[known.item]?.name, mesh: known.part?.key, material: known.material ? `material:${known.material}` : undefined, point: hit.point };
  }
  const shownPick = (p: any) => p && { ...p, point: vec(p.point) };

  /** Turn what an agent typed into exactly one id (or several, with --all). */
  function resolve(q: any, flags: any = {}): string[] {
    const s = String(q ?? '').trim();
    if (!s) throw new Problem('Say what to act on.', 'An id from `find`, a name, or: agent, env, camera, last, pointer (under the user\'s mouse), center (middle of their view), at:x,y,z');
    if (/^(agent|me|him|her)$/i.test(s) || s.toLowerCase() === d.agentName().toLowerCase()) return ['agent'];
    if (/^(env|scene|world|environment)$/i.test(s)) return ['env'];
    if (/^camera$/i.test(s)) return ['camera'];
    if (/^last$/i.test(s)) { if (!lastTarget) throw new Problem('Nothing has been edited yet, so there is no last target.'); return [lastTarget]; }
    if (/^(pointer|mouse|this|center|centre)$/i.test(s)) {
      const p = /^c/i.test(s) ? pickAt() : mouse.x >= 0 ? pickAt(mouse.x, mouse.y) : null;
      if (!p?.id) throw new Problem(/^c/i.test(s) ? 'The middle of the view is empty.' : 'The mouse is not over anything in the scene.', 'Use `find` to look by name.');
      return [p.id];
    }
    const m = s.match(/^(material|light|mesh|object):(.+)$/i);
    if (m) {
      const [kind, name] = [m[1].toLowerCase(), m[2]];
      if (kind === 'mesh') { if (!edits.part(`mesh:${name}`)) throw new Problem(`There is no mesh:${name} here.`, 'Mesh ids come from `at` and `state`.'); return [`mesh:${name}`]; }
      const names = kind === 'material' ? edits.materialNames() : kind === 'light' ? edits.lightNames() : d.sceneObjects.getObjectIds();
      const exact = names.filter((n: string) => n.toLowerCase() === name.toLowerCase());
      const close = exact.length ? exact : names.filter((n: string) => words(name).every((w) => words(n).some((x) => x.startsWith(w))));
      if (!close.length) throw new Problem(`No ${kind} called "${name}".`, `Try: find ${name} kind=${kind}`);
      if (close.length > 1 && !flags.all) throw new Problem(`"${s}" fits ${close.length} ${kind}s.`, 'Use the full id, or --all.', { candidates: close.slice(0, 12).map((n: string) => `${kind}:${n}`) });
      return (flags.all ? close : close.slice(0, 1)).map((n: string) => `${kind}:${n}`);
    }
    if (edits.doc.items[s] || env.info?.things?.some((t: any) => t.id === s)) return [s];
    const p = s.match(/^at:(-?[\d.]+),(-?[\d.]+),(-?[\d.]+)$/);
    if (p) { const t = living.sight.thingAt(new THREE.Vector3(+p[1], +p[2], +p[3]), 0.4); if (!t) throw new Problem('Nothing named is at that point.'); return [t.id]; }
    const found = search(s).filter((o) => o.kind !== 'material' && o.kind !== 'light');
    if (!found.length) {
      const other = search(s).slice(0, 8).map((o) => o.id);
      throw new Problem(`Nothing here is called "${s}".`, other.length ? 'These come close.' : 'List what there is with `find`.', other.length ? { candidates: other } : undefined);
    }
    if (flags.all) return found.map((o) => o.id);
    if (found.length > 1 && !flags.nearest && score(found[0], words(s)) - score(found[1], words(s)) < 0.9) throw new Problem(`"${s}" fits ${found.length} things.`, 'Use one id, or add --nearest (to where the user is looking) or --all.', { candidates: found.slice(0, 10).map(brief) });
    return [found[0].id];
  }

  // ── Values ────────────────────────────────────────────────────────────────
  function value(v: any): any {
    if (typeof v !== 'string') return v;
    if (/^(true|on|yes)$/i.test(v)) return true;
    if (/^(false|off|no)$/i.test(v)) return false;
    if (v !== '' && Number.isFinite(Number(v))) return Number(v);
    if (/^-?[\d.]+(,-?[\d.]+)+$/.test(v)) return v.split(',').map(Number);
    return v;
  }
  const need3 = (k: string, v: any) => { if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)) throw new Problem(`${k} takes three numbers, like ${k}=1,0,2`); return v; };
  const color = (k: string, v: any) => { const s = String(v); const test = new Option().style; test.color = s; if (!COLOR_WORDS.test(s) || !test.color) throw new Problem(`${k}: "${s}" is not a color.`, 'Use #rrggbb or a CSS color name.'); return s; };
  function materialValue(k: string, v: any): any {
    if (['color', 'tint', 'emissive'].includes(k)) return color(k, v);
    if (['roughness', 'metalness', 'opacity'].includes(k)) { if (typeof v !== 'number' || v < 0 || v > 1) throw new Problem(`${k} goes from 0 to 1.`); return v; }
    return v;
  }
  /** A place in the scene: coordinates, or a word for one. */
  function spot(v: any): THREE.Vector3 {
    if (Array.isArray(v)) return v.length === 2 ? new THREE.Vector3(v[0], living.map?.groundAt(v[0], v[1]) ?? avatar.getGroup()?.position.y ?? 0, v[1]) : new THREE.Vector3(...need3('at', v));
    if (/^(user|camera)$/i.test(v)) return living.userGround();
    if (/^(pointer|center|centre)$/i.test(v)) { const p = /^p/i.test(v) ? (mouse.x >= 0 ? pickAt(mouse.x, mouse.y) : null) : pickAt(); if (!p) throw new Problem(`${v} is not on anything.`); return p.point.clone(); }
    const [id] = resolve(v, { nearest: true });
    if (id === 'agent') return avatar.getGroup().position.clone();
    const t = things().find((x: any) => x.id === id.replace(/^object:/, ''));
    if (!t) throw new Problem(`${id} has no place of its own.`);
    return new THREE.Vector3(...t.position);
  }
  const topOf = (id: string, item: Item, own: string) => { const t = things().find((x: any) => x.id === id.replace(/^object:/, '')); if (!t) throw new Problem(`Cannot put something on ${id}.`); 
    const mine = things().find((x: any) => x.id === own)?.size ?? (Array.isArray(item.spec?.size) ? item.spec.size : typeof item.spec?.size === 'number' ? [item.spec.size, 0, item.spec.size] : [0.24, 0, 0.24]);
    return edits.restingPlace(t, Math.max(mine[0], mine[2]) / 2, own);
  };

  /** Movement words shared by set, add and dup. `now` is where the item is before the change. */
  function placing(id: string, item: Item, props: any, now: { position: number[]; rotation: number[]; scale: number[] }): string[] {
    const used: string[] = [], take = (k: string) => { if (!(k in props)) return undefined; used.push(k); return props[k]; };
    let p = [...now.position], r = [...now.rotation], s = [...now.scale], v: any, moved = false;
    if ((v = take('at')) !== undefined) { const x = spot(v); p = x.toArray(); moved = true; }
    if ((v = take('on')) !== undefined) { p = topOf(resolve(v, { nearest: true })[0], item, id).toArray(); moved = true; }
    if ((v = take('position')) !== undefined) { p = Array.isArray(v) && v.length === 2 ? spot(v).toArray() : need3('position', v); moved = true; }
    ['x', 'y', 'z'].forEach((k, i) => { if ((v = take(k)) !== undefined) { if (typeof v !== 'number') throw new Problem(`${k} takes a number.`); p[i] = v; moved = true; } });
    if ((v = take('move')) !== undefined) { need3('move', v); p = p.map((n, i) => n + v[i]); moved = true; }
    if ((v = take('raise')) !== undefined) { p[1] += v; moved = true; }
    if ((v = take('ground')) !== undefined && v) { const g = living.map?.groundAt(p[0], p[2]); if (g == null) throw new Problem('There is no ground there.'); p[1] = g; moved = true; }
    if ((v = take('rotation')) !== undefined) r = typeof v === 'number' ? [0, v, 0] : need3('rotation', v);
    if ((v = take('turn')) !== undefined) r[1] += v;
    if ((v = take('face')) !== undefined) { const t = v === 'user' ? camera.position : spot(v); r[1] = THREE.MathUtils.radToDeg(Math.atan2(t.x - p[0], t.z - p[2])); }
    if ((v = take('scale')) !== undefined) s = typeof v === 'number' ? [v, v, v] : need3('scale', v);
    if ((v = take('grow')) !== undefined) s = s.map((n) => n * v);
    if (s.some((n) => !n)) throw new Problem('scale cannot be 0.', 'Hide it with visible=false, or remove it with rm.');
    const round = (a: number[]) => a.map((n) => Math.round(n * 10000) / 10000);
    if (moved || item.position) item.position = round(p);
    if (r.some((n, i) => n !== now.rotation[i])) item.rotation = round(r);
    if (s.some((n, i) => n !== now.scale[i])) item.scale = round(s);
    return used;
  }
  function setItem(doc: Doc, id: string, props: any): void {
    const kind = kindOf(id);
    const item: Item = doc.items[id] ?? (doc.items[id] = { from: kind === 'mesh' ? 'mesh' : 'thing' });
    const position = item.position ?? edits.pivot(id, item);
    if (!position) { delete doc.items[id]; throw new Problem(`"${id}" is not part of this scene.`); }
    const used = new Set(placing(id, item, props, { position, rotation: item.rotation ?? [0, 0, 0], scale: item.scale ?? [1, 1, 1] }));
    for (const [k, v] of Object.entries(props)) {
      if (used.has(k)) continue;
      if (item.spec?.light && LIGHT_KEYS.includes(k)) { (item.light ??= {})[k] = k === 'color' ? color(k, v) : v; continue; }
      if (k === 'visible') item.visible = Boolean(v);
      else if (k === 'name') item.name = String(v);
      else if (k === 'alone') item.alone = Boolean(v);
      else if (k === 'seat') item.seat = v === false ? undefined : v === true ? 0.47 : v;
      else if (MATERIAL_KEYS.includes(k)) { item.material ??= {}; if (v === 'original' || v === null) delete item.material[k]; else item.material[k] = materialValue(k, v); if (k === 'color') delete item.material.tint; if (k === 'tint') delete item.material.color; }
      else if (item.from === 'add' && ['size', 'text', 'height', 'background', 'url', 'kind'].includes(k)) item.spec = { ...item.spec, [k]: v };
      else throw new Problem(`${id} has no property "${k}".`, `Where: at on position x y z move raise ground rotation turn face scale grow. Look: ${MATERIAL_KEYS.join(' ')}. Also: visible name seat alone${item.from === 'add' ? ' size text height background url' : ''}. Colors can go back with color=original.`);
    }
  }
  const check = (keys: string[], props: any, what: string) => { for (const k of Object.keys(props)) if (!keys.includes(k)) throw new Problem(`${what} has no property "${k}".`, `It has: ${keys.join(' ')}`); };
  function setAny(doc: Doc, id: string, props: any): void {
    const kind = kindOf(id);
    if (kind === 'material') { check(MATERIAL_KEYS, props, 'A material'); const n = id.slice(9), m = (doc.materials[n] ??= {}); for (const [k, v] of Object.entries(props)) { if (v === 'original') delete m[k]; else m[k] = materialValue(k, v); if (k === 'color') delete m.tint; if (k === 'tint') delete m.color; } if (!Object.keys(m).length) delete doc.materials[n]; return; }
    if (kind === 'light') {
      const n = id.slice(6), l = (doc.lights[n] ??= {}), now = edits.light(n);
      if (props.move) { props = { ...props, position: now.position.toArray().map((x: number, i: number) => x + need3('move', props.move)[i]) }; delete props.move; }
      if (props.brighter) { props = { ...props, intensity: now.intensity * props.brighter }; delete props.brighter; }
      check(LIGHT_KEYS, props, 'A light');
      for (const [k, v] of Object.entries(props)) { if (v === 'original') delete l[k]; else l[k] = k === 'color' ? color(k, v) : ['position', 'target'].includes(k) ? need3(k, v) : v; }
      return;
    }
    if (kind === 'env') { check(ENV_KEYS, props, 'The environment'); for (const [k, v] of Object.entries(props)) { if (v === 'original') delete doc.env[k]; else doc.env[k] = k === 'background' || (k === 'fog' && typeof v === 'string') ? color(k, v) : k === 'sky' ? String(v).split(',').map((c) => color(k, c)) : v; } return; }
    setItem(doc, id, props);
  }

  // ── Pictures ──────────────────────────────────────────────────────────────
  const shotCanvas = document.createElement('canvas');
  function shot(o: any): any {
    if (renderer.xr.isPresenting) throw new Problem('Pictures are not available while a headset is in use.');
    const cam = new THREE.PerspectiveCamera(o.fov ?? 55, 16 / 9, 0.05, 400);
    const from = String(o.from ?? (o.of ? 'auto' : 'user'));
    let look: THREE.Vector3 | null = null, focusOn: any = null, hide: any[] = [];
    if (o.of) {
      const [id] = resolve(o.of, { nearest: true });
      const box = new THREE.Box3();
      if (id === 'agent') { const p = avatar.getGroup().position; box.set(new THREE.Vector3(p.x - 0.4, p.y, p.z - 0.4), new THREE.Vector3(p.x + 0.4, p.y + avatar.getVisualHeight(), p.z + 0.4)); }
      else if (kindOf(id) === 'light') box.setFromCenterAndSize(edits.light(id.slice(6)).position, new THREE.Vector3(1, 1, 1));
      else if (kindOf(id) === 'mesh' && !edits.group(id)) box.copy(edits.part(id)!.box);
      else if (edits.group(id)) box.setFromObject(edits.group(id)!);
      else { const t = things().find((x: any) => x.id === id.replace(/^object:/, '')); if (!t) throw new Problem(`${id} cannot be photographed on its own.`); box.set(new THREE.Vector3(t.position[0] - t.size[0] / 2, t.position[1], t.position[2] - t.size[2] / 2), new THREE.Vector3(t.position[0] + t.size[0] / 2, t.position[1] + t.size[1], t.position[2] + t.size[2] / 2)); }
      if (box.isEmpty()) throw new Problem(`${id} has nothing to see.`, 'Is it hidden or removed?');
      focusOn = { id, box }; look = box.getCenter(new THREE.Vector3());
    }
    const numbers = value(from);
    if (from === 'user') { cam.fov = o.fov ?? camera.fov; cam.position.copy(camera.position); cam.quaternion.copy(camera.quaternion); cam.aspect = camera.aspect; if (look) cam.lookAt(look); }
    else if (from === 'agent') { const e = avatar.getHeadPosition(new THREE.Vector3()), yaw = avatar.getGroup().rotation.y; cam.position.copy(e); cam.fov = o.fov ?? 70; cam.lookAt(look ?? new THREE.Vector3(e.x + Math.sin(yaw), e.y - 0.1, e.z + Math.cos(yaw))); hide.push(avatar.getGroup()); }
    else if (Array.isArray(numbers)) { cam.position.set(...need3('from', numbers)); cam.lookAt(look ?? (o.look ? spot(value(o.look)) : controls.target)); }
    else if (from === 'top') { const c = look ?? controls.target, h = focusOn ? Math.max(3, focusOn.box.getSize(new THREE.Vector3()).length() * 1.6) : Number(o.height ?? 12); cam.position.set(c.x, c.y + h, c.z + 0.01); cam.lookAt(c); }
    else if (from === 'auto' || ['front', 'back', 'left', 'right'].includes(from)) {
      look ??= controls.target.clone();
      const size = focusOn ? focusOn.box.getSize(new THREE.Vector3()).length() : 3;
      const far = THREE.MathUtils.clamp((size * 0.72) / Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)), 0.9, 30) * (o.zoom ? 1 / o.zoom : 1);
      const side = Math.atan2(camera.position.x - look.x, camera.position.z - look.z);
      // Front is the way the subject faces, when it faces somewhere.
      const facing = focusOn?.id === 'agent' ? avatar.getGroup().rotation.y : things().find((t: any) => t.id === focusOn?.id)?.seat?.yaw ?? edits.group(focusOn?.id)?.rotation.y ?? 0;
      const turn = from === 'auto' ? null : facing + { front: 0, right: -Math.PI / 2, back: Math.PI, left: Math.PI / 2 }[from]!;
      let best: any = null;
      // Prefer the user's side, a little from above, with nothing in the way.
      for (const lift of [0.35, 0.7, 0.15]) for (let i = 0; i < 12; i++) {
        const yaw = turn != null ? turn + (i ? ((i % 2 ? 1 : -1) * Math.ceil(i / 2) * Math.PI) / 40 : 0) : side + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * (Math.PI / 6);
        const at = new THREE.Vector3(look.x + Math.sin(yaw) * Math.cos(lift) * far, look.y + Math.sin(lift) * far, look.z + Math.cos(yaw) * Math.cos(lift) * far);
        const clear = living.map ? living.map.sees(at, look, Math.max(0.35, size * 0.55)) && (living.map.groundAt(at.x, at.z) ?? -99) < at.y : true;
        const s = (clear ? 10 : 0) - i * 0.3 - Math.abs(lift - 0.35);
        if (!best || s > best.s) best = { s, at, clear };
      }
      cam.position.copy(best.at); cam.lookAt(look);
    } else { cam.position.copy(spot(numbers)).add(new THREE.Vector3(0, 1.6, 0)); cam.lookAt(look ?? controls.target); }

    // Drawn on the user's canvas and redrawn before the browser shows it, so they never see it.
    const W = canvas.width, H = canvas.height;
    let w = Math.min(Number(o.width ?? 1280), 2400), h = Math.round(from === 'user' ? w / cam.aspect : Number(o.height && from !== 'top' ? o.height : (w * 9) / 16));
    const fit = Math.min(1, W / w, H / h); w = Math.max(64, Math.round(w * fit)); h = Math.max(64, Math.round(h * fit));
    cam.aspect = w / h; cam.updateProjectionMatrix(); cam.updateMatrixWorld(true);
    const ratio = renderer.getPixelRatio(), off = [...hide, ...(o.overlays ? [] : d.overlays())].filter((x) => x?.visible);
    if (o.overlays) cam.layers.enableAll();
    try {
      for (const x of off) x.visible = false;
      renderer.setViewport(0, 0, w / ratio, h / ratio); renderer.setScissor(0, 0, w / ratio, h / ratio); renderer.setScissorTest(true);
      renderer.render(scene, cam);
      shotCanvas.width = w; shotCanvas.height = h;
      shotCanvas.getContext('2d')!.drawImage(canvas, 0, H - h, w, h, 0, 0, w, h);
    } finally {
      for (const x of off) x.visible = true;
      renderer.setScissorTest(false); renderer.setViewport(0, 0, W / ratio, H / ratio);
      renderer.render(scene, camera);
    }
    const marks = o.marks ? drawMarks(cam, w, h, focusOn?.id, Number(o.marks) > 1 ? Number(o.marks) : 24) : undefined;
    return { image: shotCanvas.toDataURL(o.png ? 'image/png' : 'image/jpeg', 0.88), width: w, height: h, from: vec(cam.position), marks };
  }
  /** Write the ids of what is in the picture onto it. */
  function drawMarks(cam: THREE.PerspectiveCamera, w: number, h: number, first: string | undefined, most: number): string[] {
    const x = shotCanvas.getContext('2d')!, f = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    const seen: any[] = [];
    for (const o of catalogue()) {
      if (!o.position || !o.size) continue;
      const p = new THREE.Vector3(o.position[0], o.position[1] + o.size[1] * 0.6, o.position[2]);
      if (!f.containsPoint(p)) continue;
      if (living.map && !living.map.sees(cam.position, p, Math.max(0.35, Math.max(...o.size) * 0.7))) continue;
      const v = p.clone().project(cam);
      seen.push({ id: o.id, x: (v.x * 0.5 + 0.5) * w, y: (-v.y * 0.5 + 0.5) * h, d: o.id === first ? -1 : p.distanceTo(cam.position) });
    }
    seen.sort((a, b) => a.d - b.d);
    x.font = '600 12px Inter, sans-serif'; x.textBaseline = 'middle';
    const boxes: number[][] = [], shown: string[] = [];
    for (const m of seen.slice(0, most * 2)) {
      if (shown.length >= most) break;
      const tw = x.measureText(m.id).width + 10, bx = Math.min(w - tw - 2, Math.max(2, m.x + 6)), by = Math.min(h - 18, Math.max(2, m.y - 8));
      if (boxes.some((b) => bx < b[0] + b[2] && bx + tw > b[0] && by < b[1] + 17 && by + 17 > b[1])) continue;
      boxes.push([bx, by, tw]); shown.push(m.id);
      x.fillStyle = '#fff'; x.beginPath(); x.arc(m.x, m.y, 3, 0, 7); x.fill();
      x.fillStyle = 'rgba(0,0,0,.82)'; x.fillRect(bx, by, tw, 17); x.fillStyle = '#fff'; x.fillText(m.id, bx + 5, by + 9);
    }
    return shown;
  }

  // ── The interface ─────────────────────────────────────────────────────────
  let refs = new Map<string, HTMLElement>();
  const visible = (el: HTMLElement) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
  const labelOf = (el: any) => (el.getAttribute('aria-label') || el.labels?.[0]?.textContent || (el.matches('input,textarea,select') ? '' : el.textContent) || el.title || el.placeholder || el.closest('.ws-row,.settings-row')?.querySelector('.ws-k,.settings-row-label')?.textContent || el.id || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  function outline(all = false): any {
    refs = new Map();
    const groups: Record<string, any[]> = {};
    let n = 0;
    const dialog = document.querySelector('.modal-backdrop.open') as HTMLElement | null;
    for (const el of (dialog ?? document).querySelectorAll('button,input,select,textarea,a[href],[role=button],[role=switch],[role=option],[tabindex="0"]') as any) {
      if (!all && !visible(el)) continue;
      if (el.closest('.ws-legacy')) continue;
      const ref = `e${++n}`;
      refs.set(ref, el);
      const on = el.getAttribute('aria-pressed') ?? el.getAttribute('aria-checked') ?? el.getAttribute('aria-selected');
      const where = dialog ? 'dialog' : el.closest('.ws-title') ? 'title bar' : el.closest('.ws-rail') ? 'tools' : el.closest('.ws-left') ? 'outliner' : el.closest('.ws-right,[class*=insp]') ? 'inspector' : el.closest('.ws-dock,#ws-dock') ? 'bottom dock' : el.closest('.viewport-container') ? 'viewport' : 'other';
      (groups[where] ??= []).push({ ref, id: el.id || undefined, is: el.getAttribute('role') ?? (el.tagName === 'INPUT' ? `input ${el.type}` : el.tagName.toLowerCase()), label: labelOf(el), value: el.matches('input,textarea,select') ? (el.type === 'password' ? (el.value ? '(hidden)' : '') : el.type === 'checkbox' ? el.checked : el.value) : undefined, on: on == null ? undefined : on === 'true', disabled: el.disabled || undefined });
    }
    return groups;
  }
  function element(q: string): any {
    if (refs.get(q)?.isConnected) return refs.get(q);
    if (/^e\d+$/.test(q)) throw new Problem(`${q} is out of date.`, 'Run `ui` again for fresh refs.');
    let el: any = document.getElementById(q.replace(/^#/, ''));
    if (!el) try { el = document.querySelector(q); } catch { /* a label, then */ }
    if (el) return el;
    outline(true);
    const all = [...refs].filter(([, e]) => labelOf(e).toLowerCase() === q.toLowerCase()), some = all.length ? all : [...refs].filter(([, e]) => labelOf(e).toLowerCase().includes(q.toLowerCase()));
    const seen = some.filter(([, e]) => visible(e)), pick = seen.length ? seen : some;
    if (!pick.length) throw new Problem(`Nothing in the interface is called "${q}".`, 'List it with `ui`.');
    if (pick.length > 1) throw new Problem(`"${q}" fits ${pick.length} controls.`, 'Use a ref.', { candidates: pick.slice(0, 10).map(([ref, e]) => ({ ref, label: labelOf(e), id: e.id || undefined })) });
    return pick[0][1];
  }
  function type(el: any, text: string, enter: boolean): void {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement : el.tagName === 'SELECT' ? HTMLSelectElement : HTMLInputElement;
    if (el.tagName === 'SELECT') { const o = [...el.options].find((x: any) => x.value === text || x.textContent.trim().toLowerCase() === text.toLowerCase()); if (!o) throw new Problem(`No option "${text}".`, `Options: ${[...el.options].map((x: any) => x.textContent.trim()).join(', ')}`); text = o.value; }
    if (el.type === 'checkbox') { if (el.checked !== Boolean(value(text))) el.click(); return; }
    Object.getOwnPropertyDescriptor(proto.prototype, 'value')!.set!.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
    if (enter) for (const t of ['keydown', 'keyup']) el.dispatchEvent(new KeyboardEvent(t, { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
  }

  // ── Running code ──────────────────────────────────────────────────────────
  function plain(v: any, depth = 0, seen = new Set()): any {
    if (v == null || typeof v === 'boolean' || typeof v === 'string') return v;
    if (typeof v === 'number') return Number.isFinite(v) ? v : String(v);
    if (typeof v === 'function') return `[function ${v.name}]`;
    if (typeof v !== 'object') return String(v);
    if (v.isVector3 || v.isVector2) return v.toArray();
    if (v.isColor) return `#${v.getHexString()}`;
    if (v.isEuler) return v.toArray().slice(0, 3);
    if (v.isObject3D) return { type: v.type, name: v.name, position: vec(v.position), children: v.children.length, visible: v.visible };
    if (v.isMaterial) return describeMaterial(v);
    if (v instanceof Element) return `<${v.tagName.toLowerCase()}${v.id ? ` id="${v.id}"` : ''}>`;
    if (v instanceof Error) return `${v.name}: ${v.message}`;
    if (seen.has(v)) return '[circular]';
    if (depth > 5) return '[…]';
    seen.add(v);
    if (v instanceof Map) return plain(Object.fromEntries(v), depth, seen);
    if (Array.isArray(v) || ArrayBuffer.isView(v) || v instanceof Set) return [...(v as any)].slice(0, 200).map((x) => plain(x, depth + 1, seen));
    return Object.fromEntries(Object.entries(v).slice(0, 80).map(([k, x]) => [k, plain(x, depth + 1, seen)]));
  }
  const context = (owner: string, log: (...a: any[]) => void) => ({
    THREE, scene, camera, renderer, controls, avatar, living, env, ui: d.ui, connection: d.connection, edits,
    /** The same commands the CLI has: await live('set', 'chair-1', { color: 'red' }). */
    live: (op: string, ...rest: any[]) => { const props = rest.length && rest.at(-1) && typeof rest.at(-1) === 'object' ? rest.pop() : {}; return run({ op, args: rest, props, flags: {}, by: owner }); },
    onFrame: (fn: (dt: number) => void) => { (frames.get(owner) ?? frames.set(owner, new Set()).get(owner))!.add(fn); return () => frames.get(owner)?.delete(fn); },
    find: (q: string) => search(q), log,
  });
  async function execute(code: string, owner: string): Promise<{ result: any; logs: string[] }> {
    const logs: string[] = [], log = (...a: any[]) => logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(plain(x)))).join(' ').slice(0, 2000));
    const ctx: any = context(owner, log), names = Object.keys(ctx);
    let fn: any;
    // An expression gives its value; anything longer uses return.
    try { fn = new AsyncFunction(...names, 'console', `return (${code.trim().replace(/;$/, '')}\n)`); }
    catch { try { fn = new AsyncFunction(...names, 'console', code); } catch (e: any) { throw new Problem(`The code does not parse: ${e.message}`); } }
    try { return { result: await fn(...names.map((n) => ctx[n]), { ...console, log, info: log, warn: log, error: log }), logs }; }
    catch (e: any) { if (e instanceof Problem) throw e; throw new Problem(`${e?.name ?? 'Error'}: ${e?.message ?? e}`, undefined, { logs, stack: String(e?.stack ?? '').split('\n').slice(0, 4) }); }
  }
  function stopMod(name: string): void { const m = mods.get(name); try { m?.stop?.(); } catch (e: any) { noteError(`mod ${name}: ${e.message}`); } frames.delete(`mod:${name}`); mods.delete(name); }
  async function startMod(name: string, code: string): Promise<any> {
    stopMod(name);
    const m: any = { code };
    mods.set(name, m);
    try { const { result, logs } = await execute(code, `mod:${name}`); if (typeof result === 'function') m.stop = result; return { logs }; }
    catch (e: any) { m.error = e.message; frames.delete(`mod:${name}`); noteError(`mod ${name}: ${e.message}`); throw e; }
  }

  // ── Commands ──────────────────────────────────────────────────────────────
  const nextId = (doc: Doc, base: string) => { const b = base.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'item'; const used = new Set([...Object.keys(doc.items), ...(env.info?.things ?? []).map((t: any) => t.id)]); if (!used.has(b)) return b; let n = 2; while (used.has(`${b}-${n}`)) n++; return `${b}-${n}`; };
  const agentAct = async (type: string, rest: any) => { const r: any = await living.perform({ type, ...rest }); if (!r.ok) throw new Problem(r.detail); return { did: r.detail, agent: { position: vec(avatar.getGroup().position), seat: living.orders.seatName ?? undefined } }; };
  const present = () => { if (!living.body()) throw new Problem('There is no agent in the scene.'); };

  const commands: Record<string, (a: any[], p: any, f: any, by: string) => any> = {
    state() {
      const g = living.body() ? avatar.getGroup() : null, look = pickAt(), under = mouse.over ? pickAt(mouse.x, mouse.y) : null, m = avatar.getMotion?.();
      const has = (c: string) => document.body.classList.contains(c);
      return {
        scene: { id: env.slug, name: env.info?.name, about: env.info?.setting, things: things().length, lights: edits.lightNames().length, materials: edits.materialNames().length },
        agent: g ? { name: d.agentName(), slug: d.agentSlug(), position: vec(g.position), facing: Math.round(THREE.MathUtils.radToDeg(g.rotation.y)), doing: m?.showing || undefined, seat: living.orders.seatName ?? undefined, selected: living.area.selected } : null,
        user: { lookingAt: shownPick(look), mouseOver: shownPick(under), camera: { position: vec(camera.position), target: vec(controls.target), fov: camera.fov, following: living.life.following }, playing: living.playing || undefined, paused: living.paused || undefined, firstPerson: living.play.firstPerson || undefined, windowVisible: document.visibilityState === 'visible', typing: /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName ?? '') || undefined },
        ui: { panels: d.workstation.panels.state(), dialog: document.querySelector('.modal-backdrop.open') ? true : undefined },
        edits: { items: Object.keys(edits.doc.items).length, materials: Object.keys(edits.doc.materials).length, lights: Object.keys(edits.doc.lights).length, env: Object.keys(edits.doc.env).length || undefined, css: css.length || undefined, mods: [...mods.keys()], undo: past.at(-1)?.label, redo: future.at(-1)?.label },
        errors: errors.length ? errors.slice(-5) : undefined,
      };
    },
    find(a, p, f) {
      let list = search(a.join(' '), p.near != null ? spot(p.near) : undefined);
      if (p.kind) list = list.filter((o) => o.kind.includes(p.kind)); else if (!a.length) list = list.filter((o) => o.kind !== 'material');
      if (p.within != null) { const c = p.near != null ? spot(p.near) : focus(); list = list.filter((o) => away(o, c) <= p.within); }
      if (f.visible) list = list.filter((o) => userSees(o));
      const limit = p.limit ?? 20;
      return { found: list.length, results: list.slice(0, limit).map(brief), more: list.length > limit ? `limit=${list.length} shows all` : undefined };
    },
    at(a) {
      const v = a.length ? value(a[0]) : 'center';
      if (Array.isArray(v) && v.length === 2) return shownPick(pickAt(v[0], v[1])) ?? { nothing: true };
      if (/^(pointer|mouse|this)$/.test(v)) return (mouse.x >= 0 && shownPick(pickAt(mouse.x, mouse.y))) || { nothing: true };
      if (/^cent/.test(v)) return shownPick(pickAt()) ?? { nothing: true };
      const c = spot(v), named = Array.isArray(v) ? null : things().find((t: any) => t.id === resolve(v, { nearest: true })[0]);
      if (named) c.y += named.size[1] / 2;
      const seen = new Map<string, any>();
      // Look at the spot from all around to learn what is there and what it is made of.
      for (const dir of [[0, -1, 0], [1, -0.3, 0], [-1, -0.3, 0], [0, -0.3, 1], [0, -0.3, -1]]) { const n = new THREE.Vector3(...dir).normalize(); ray.set(c.clone().addScaledVector(n, -Math.max(0.6, named ? Math.max(...named.size) : 0.6)), n); ray.layers.set(0); const h = hitAlong(); if (h) seen.set(`${h.id}${h.material}`, shownPick(h)); }
      return { at: vec(c), ground: living.map?.groundAt(c.x, c.z) ?? undefined, place: living.sight.describeSpot(c), here: [...seen.values()] };
    },
    get(a, _p, f) {
      const out = resolve(a.join(' '), f).map((id) => {
        const kind = kindOf(id);
        if (kind === 'material') return { id, ...edits.materialInfo(id.slice(9)), edits: edits.doc.materials[id.slice(9)] };
        if (kind === 'light') { const l = edits.light(id.slice(6)); return { id, type: l.type, color: `#${l.color.getHexString()}`, intensity: r2(l.intensity), range: l.distance && r2(l.distance), angle: l.angle && Math.round(THREE.MathUtils.radToDeg(l.angle)), position: vec(l.position), visible: l.visible, edits: edits.doc.lights[id.slice(6)] }; }
        if (kind === 'env') return { id, exposure: r2(renderer.toneMappingExposure), reflections: r2(scene.environmentIntensity), fog: Boolean(scene.fog), lights: edits.lightNames(), edits: edits.doc.env };
        if (kind === 'camera') return commands.camera(['get'], {}, {}, '');
        if (kind === 'agent') return commands.state([], {}, {}, '').agent;
        const t = things().find((x: any) => x.id === id.replace(/^object:/, '')), item = edits.doc.items[id];
        const mats = new Set<string>();
        edits.group(id)?.traverse((o: any) => o.isMesh && [o.material].flat().forEach((m: any) => mats.add(JSON.stringify(describeMaterial(m)))));
        if (!mats.size) for (const m of commands.at([id], {}, {}, '').here ?? []) if (m.id === id && m.material) mats.add(JSON.stringify(edits.materialInfo(m.material.slice(9))));
        return { ...(t ? brief({ ...t }) : { id, name: item?.name, removed: item?.deleted, hidden: item?.visible === false || undefined }), rotation: item?.rotation ?? [0, 0, 0], scale: item?.scale ?? [1, 1, 1], materials: [...mats].map((m) => JSON.parse(m)), separate: kind === 'thing' ? edits.hasOwnParts(id) : undefined, edits: item };
      });
      return out.length === 1 ? out[0] : { results: out };
    },
    async set(a, p, f, by) {
      if (!Object.keys(p).length) throw new Problem('Nothing to change.', 'For example: set terrace-chair-1 color=red turn=45');
      const ids = resolve(a.join(' '), f);
      if (ids[0] === 'agent') return commands.agent(['place'], p, f, by);
      if (ids[0] === 'camera') return commands.camera(['set'], p, f, by);
      const objects = ids.filter((i) => i.startsWith('object:'));
      for (const id of objects) moveObject(id.slice(7), p);
      const rest = ids.filter((i) => !i.startsWith('object:'));
      if (rest.length) await change(`${rest.length > 1 ? `${rest.length} things` : rest[0]}: ${Object.entries(p).map(([k, v]) => `${k}=${v}`).join(' ')}`.slice(0, 120), by, (doc) => { for (const id of rest) setAny(doc, id, p); });
      lastTarget = ids[0];
      return ids.length > 1 ? { changed: ids } : commands.get([ids[0]], {}, {}, by);
    },
    async add(a, p, f, by) {
      let kind = String(a[0] ?? '');
      if (!ADD_KINDS.includes(kind)) throw new Problem(`Cannot add "${kind}".`, `Kinds: ${ADD_KINDS.join(', ')}. Models and pictures: add model url=chair.glb, add image url=poster.png (files on this PC work).`);
      const props = { ...p }, spec: any = { kind };
      if (kind === 'text') spec.text = props.text ?? a.slice(1).join(' ');
      if (kind === 'text' && !spec.text) throw new Problem('Say what the text is: add text "Open late" size=0.3');
      for (const k of ['size', 'url', 'height', 'background']) if (k in props) { spec[k] = props[k]; delete props[k]; }
      delete props.text;
      if (['model', 'image'].includes(kind) && !spec.url) throw new Problem(`${kind} needs url=, a file on this PC or a web address.`);
      if (['light', 'spot', 'sun'].includes(kind)) spec.light = true;
      if (!['at', 'on', 'position', 'x', 'z'].some((k) => k in props)) props.at = 'center';
      let id = '';
      await change(`add ${kind}`, by, (doc) => {
        id = props.id ? String(props.id) : nextId(doc, props.name ?? kind);
        delete props.id;
        if (doc.items[id]) throw new Problem(`"${id}" exists already.`);
        doc.items[id] = { from: 'add', spec, name: String(props.name ?? (kind === 'text' ? `sign: ${spec.text}` : kind)), position: [0, 0, 0] };
        setItem(doc, id, props);
        // Anything not placed on something stands on the ground, except lights, which hang.
        if (spec.light && !['on', 'position', 'y', 'raise'].some((k) => k in props)) doc.items[id].position![1] += 2;
      });
      lastTarget = id;
      return { added: id, ...commands.get([id], {}, {}, by) };
    },
    async dup(a, p, f, by) {
      const [src] = resolve(a.join(' '), f), made: string[] = [], times = Math.min(200, p.count ?? 1), props = { ...p };
      delete props.count;
      if (!['thing', 'mesh', 'added'].includes(kindOf(src))) throw new Problem(`${src} cannot be copied.`);
      await change(`copy ${src}${times > 1 ? ` ×${times}` : ''}`, by, (doc) => {
        const from: Item = doc.items[src] ?? { from: kindOf(src) === 'mesh' ? 'mesh' : 'thing' };
        let at = from.position ?? edits.pivot(src, from)!;
        for (let i = 0; i < times; i++) {
          const id = nextId(doc, src.replace(/^mesh:/, 'mesh-').replace(/-\d+$/, ''));
          const item: Item = { ...copy(from), position: [...at], deleted: undefined };
          if (from.from !== 'add') item.spec = { ...(item.spec ?? {}), copyOf: (from.spec?.copyOf as string) ?? src };
          doc.items[id] = item;
          const q: any = { ...props };
          if (!Object.keys(q).some((k) => ['at', 'on', 'position', 'x', 'z', 'move'].includes(k))) q.move = [0.8, 0, 0];
          setItem(doc, id, q);
          at = item.position!;
          if (item.name == null) item.name = things().find((t: any) => t.id === src)?.name;
          made.push(id);
        }
      });
      lastTarget = made.at(-1)!;
      return { added: made };
    },
    async rm(a, _p, f, by) {
      const ids = resolve(a.join(' '), f);
      if (ids.some((i) => ['agent', 'env', 'camera'].includes(i) || /^material:/.test(i))) throw new Problem('That cannot be removed.');
      for (const i of ids.filter((x) => x.startsWith('object:'))) d.sceneObjects.remove(i.slice(7));
      const rest = ids.filter((i) => !i.startsWith('object:'));
      if (rest.length) await change(`remove ${rest.length > 1 ? `${rest.length} things` : rest[0]}`, by, (doc) => {
        for (const id of rest) {
          if (id.startsWith('light:')) (doc.lights[id.slice(6)] ??= {}).visible = false;
          else if (doc.items[id]?.from === 'add' || doc.items[id]?.spec?.copyOf) delete doc.items[id];
          else (doc.items[id] ??= { from: kindOf(id) === 'mesh' ? 'mesh' : 'thing' }).deleted = true;
        }
      });
      return { removed: ids, undo: 'specter live undo' };
    },
    async reset(a, _p, f, by) {
      if (!a.length && !f.all) throw new Problem('Say what to put back, or --all for every edit in this scene.');
      if (f.all && !a.length) { await change('put the whole scene back', by, (doc) => { Object.assign(doc, emptyDoc()); }); if (f.css) setCss(''); return { reset: 'everything' }; }
      const touched = (id: string) => id.startsWith('material:') ? doc0.materials[id.slice(9)] : id.startsWith('light:') ? doc0.lights[id.slice(6)] : id === 'env' ? Object.keys(doc0.env).length : doc0.items[id], doc0: Doc = edits.doc;
      const q = a.join(' '), gone = Object.keys(edits.doc.items).filter((i) => i === q || (edits.doc.items[i].deleted && words(q).every((w) => words(i).includes(w))));
      const ids = gone.length ? gone : resolve(q, f).filter(touched);
      if (!ids.length) throw new Problem(`"${q}" has no edits to put back.`, 'edits lists what has been changed.');
      await change(`put back ${ids.join(', ')}`.slice(0, 120), by, (doc) => { for (const id of ids) { if (id.startsWith('material:')) delete doc.materials[id.slice(9)]; else if (id.startsWith('light:')) delete doc.lights[id.slice(6)]; else if (id === 'env') doc.env = {}; else delete doc.items[id]; } });
      return { reset: ids };
    },
    edits: () => ({ scene: env.slug, ...edits.doc, css: css || undefined }),
    async undo(a) { const u = await undo(value(a[0]) || 1); return { undone: u, next: past.at(-1)?.label }; },
    async redo(a) { const u = await redo(value(a[0]) || 1); return { redone: u }; },
    history: () => ({ done: past.slice(-30).map((h, i, l) => ({ back: l.length - i, by: h.by || undefined, label: h.label, secondsAgo: Math.round((Date.now() - h.at) / 1000) })).reverse(), undone: future.map((h) => h.label).reverse() }),

    async shot(_a, p, f) { await attaching; return shot({ ...p, ...f }); },
    async camera(a, p, f) {
      const what = a[0] ?? 'get', now = () => ({ position: vec(camera.position), target: vec(controls.target), fov: camera.fov, following: living.life.following });
      if (what === 'get') return now();
      if (living.play.firstPerson) throw new Problem('The user is walking around in first person; the camera is theirs.', 'Pictures still work: shot.');
      const seconds = p.seconds ?? 0.6;
      if (what === 'set') { check(['position', 'target', 'fov', 'seconds'], p, 'The camera'); if (p.fov) { camera.fov = p.fov; camera.updateProjectionMatrix(); } if (p.position || p.target) { living.life.following = false; living.life.glideTo(p.target ? spot(p.target) : controls.target.clone(), p.position ? new THREE.Vector3(...need3('position', p.position)) : camera.position.clone(), seconds); } }
      else if (what === 'focus') { const [id] = resolve(a.slice(1).join(' '), { nearest: true }); const c = spot(id); if (id !== 'agent') { const t = things().find((x: any) => x.id === id); if (t) c.y += t.size[1] / 2; } else c.y += 1; const s = shotSpot(id, c); living.life.following = false; living.life.glideTo(c, s, seconds); }
      else if (what === 'follow') living.life.follow(a[1] !== 'off');
      else throw new Problem(`camera ${what}?`, 'camera get | set position=x,y,z target=x,y,z fov=50 | focus <thing> | follow [off]');
      return now();
    },
    async agent(a, p, f, by) {
      present();
      const what = a[0], rest = a.slice(1).join(' '), g = avatar.getGroup();
      const go = async (speed: string) => {
        const v = value(rest || p.at);
        if (Array.isArray(v) || ['pointer', 'center'].includes(v)) { const r = await living.orders.walkTo(spot(v), speed); if (!r.ok) throw new Problem(r.detail); return { did: r.detail, agent: { position: vec(g.position) } }; }
        if (/^user$/i.test(v)) return agentAct('action:walk_to', { target: 'user', speed });
        const [id] = resolve(v, { nearest: true, ...f });
        return agentAct('action:walk_to', { target: id.replace(/^object:/, ''), speed });
      };
      const which = () => (rest ? resolve(rest, { nearest: true, ...f })[0].replace(/^object:/, '') : '');
      switch (what) {
        case 'go': case 'walk': return go('walk');
        case 'run': return go('fast');
        case 'sit': return agentAct('action:sit_on', { target: which() });
        case 'stand': return agentAct('action:stand', {});
        case 'stop': living.orders.stop(); return { did: 'stopped' };
        case 'touch': return agentAct('action:interact', { target: which(), motion: p.motion, seconds: p.seconds });
        case 'do': if (!rest) throw new Problem('Describe the motion: agent do "A person waves with their right hand."'); if (!avatar.performMotion(rest, p.seconds ?? 5)) throw new Problem('The body motion service is not ready.'); return { did: rest };
        case 'gesture': d.gesture(rest); return { did: rest };
        case 'say': d.say(rest); return { sent: rest, note: 'His answer shows in the console; follow it with: events' };
        case 'look': { if (['left', 'right', 'behind', 'ahead', 'user'].includes(rest)) return agentAct('action:look_around', { target: rest }); avatar.faceToward(spot(value(rest)).add(new THREE.Vector3(0, 1.2, 0))); return { did: `faced ${rest}` }; }
        case 'sees': return living.sees();
        case 'place': {
          const item: any = {}; const now = { position: g.position.toArray(), rotation: [0, THREE.MathUtils.radToDeg(g.rotation.y), 0], scale: [1, 1, 1] };
          const known = placing('agent', item, p, now);
          for (const k of Object.keys(p)) if (!known.includes(k) || ['scale', 'grow'].includes(k)) throw new Problem(`The agent has no property "${k}" to set.`, 'at position x y z move turn rotation face');
          if (item.position) { living.orders.stop(); avatar.moveTo(new THREE.Vector3(...item.position)); }
          if (item.rotation) g.rotation.set(0, THREE.MathUtils.degToRad(item.rotation[1]), 0);
          d.workstation.agentMoved();
          return { agent: { position: vec(g.position), facing: Math.round(THREE.MathUtils.radToDeg(g.rotation.y)) } };
        }
        case 'use': { if (!rest) throw new Problem('agent use <slug>'); d.workstation.selectShell(rest); return { switching: rest }; }
        default: throw new Problem(`agent ${what ?? ''}?`, 'agent go|run|sit|stand|stop|touch|look|sees|do|gesture|say|place|use');
      }
    },
    async env(a, _p) {
      const list = (await (await fetch('/api/environments', { cache: 'no-store' })).json()).environments ?? [];
      if (!a.length || a[0] === 'list') return { now: env.slug, scenes: list.map((e: any) => ({ id: e.slug ?? e, name: e.name })) };
      const id = a[0] === 'load' ? a[1] : a[0];
      if (!list.some((e: any) => (e.slug ?? e) === id)) throw new Problem(`No scene called "${id}".`, `Scenes: ${list.map((e: any) => e.slug ?? e).join(', ')}`);
      await d.workstation.loadEnvironment(id);
      sceneLoaded();
      return { now: env.slug };
    },
    async play(a) { const p = living.play, w = a[0] ?? 'status'; if (w === 'start') p.play(); else if (w === 'pause') { if (!p.paused) p.pause(); } else if (w === 'resume') { if (p.paused) p.pause(); } else if (w === 'stop') p.stop(); else if (w !== 'status') throw new Problem('play start|pause|resume|stop|status'); return { playing: p.playing, paused: p.paused, firstPerson: p.firstPerson }; },

    ui(a, p, f) {
      const what = a[0];
      // The panel says Chat; its id is still console.
      if (/^(tab|show|hide)$/.test(what) && a[1] === 'chat') a = [what, 'console'];
      if (what === 'run' && /^(tab|panel):chat$/.test(a[1])) a = [what, 'tab:console'];
      if (!what || what === 'list') return { commands: d.workstation.commandNames(), controls: outline(f.all) };
      const q = String(a[1] ?? '');
      if (what === 'click') { const el = element(a.slice(1).join(' ')); if (el.disabled) throw new Problem(`"${labelOf(el)}" is disabled.`); el.click(); return { clicked: labelOf(el) }; }
      if (what === 'type') { const el = element(q); type(el, a.slice(2).join(' '), Boolean(f.enter)); return { typed: labelOf(el) }; }
      if (what === 'key') { const parts = q.split('+'), key = parts.pop()!; document.dispatchEvent(new KeyboardEvent('keydown', { key, code: key.length === 1 ? (/\d/.test(key) ? `Digit${key}` : `Key${key.toUpperCase()}`) : key, ctrlKey: parts.includes('ctrl'), shiftKey: parts.includes('shift'), altKey: parts.includes('alt'), bubbles: true })); return { pressed: q }; }
      if (what === 'run') { if (!/^(env|tab|panel):/.test(q) && !d.workstation.commandNames().includes(q)) throw new Problem(`No menu command "${q}".`, d.workstation.commandNames().join(' ')); d.workstation.runCommand(q); return { ran: q }; }
      if (what === 'tab') { d.workstation.runCommand(`tab:${q}`); return { tab: d.workstation.activeTab() }; }
      if (what === 'show' || what === 'hide' || what === 'size') {
        const { panels } = d.workstation, sides = ['left', 'right', 'dock'];
        const known = (name: string) => { if (!sides.includes(name) && !panels.has(name)) throw new Problem(`There is no panel "${name}".`, PANELS.map((x) => x.id).concat(sides).join(' ')); return name; };
        if (what === 'size') {
          const sizes = Object.entries(p).filter(([, v]) => Number.isFinite(Number(v)));
          if (!sizes.length) throw new Problem('Which size?', 'ui size left=300 dock=400');
          for (const [name] of sizes) known(name);
          for (const [name, v] of sizes) panels.resize(name, Number(v));
        } else if (sides.includes(known(q))) panels.setRegion(q as any, what === 'show');
        else if (what === 'show') panels.show(q); else panels.close(q);
        return panels.state();
      }
      if (what === 'notify') { d.ui.addNotification(a.slice(1).join(' ')); return { notified: true }; }
      if (what === 'html') { const el = element(q); return { html: el.outerHTML.slice(0, p.limit ?? 6000) }; }
      throw new Problem(`ui ${what}?`, 'ui | ui click <ref or label> | type <ref> <text> [--enter] | key ctrl+j | run <command> | tab <name> | show/hide <panel>|left|right|dock | size left=300 | notify <text> | html <selector>');
    },
    async css(a, p, _f, by) {
      const what = a[0] ?? 'get', text = p.text ?? a.slice(1).join(' ');
      if (what === 'get') return { css };
      if (!['set', 'add', 'clear'].includes(what)) throw new Problem(`css ${what}?`, 'css get | set <css> | add <css> | clear. Long CSS: css set - and give it on standard input. --ws-accent is the main color.');
      const next = what === 'clear' ? '' : what === 'add' ? `${css}\n${text}`.trim() : text, before = state();
      const test = new CSSStyleSheet(); test.replaceSync(next);
      if (next.trim() && !test.cssRules.length) throw new Problem('That is not CSS the browser understands.');
      setCss(next);
      if (!batch) remember(before, `css ${what}`, by);
      return { rules: test.cssRules.length };
    },
    async eval(a, p) { const code = p.code ?? a.join(' '); if (!code.trim()) throw new Problem('No code given.'); const { result, logs } = await execute(code, 'eval'); return { result: plain(result), logs: logs.length ? logs : undefined }; },
    async mod(a, p, _f, by) {
      const what = a[0] ?? 'list', name = String(a[1] ?? '');
      if (what === 'list') return { mods: [...mods].map(([n, m]) => ({ name: n, running: !m.error, error: m.error, lines: m.code.split('\n').length })) };
      if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(name)) throw new Problem('Give the mod a name in small letters, digits and dashes.');
      if (what === 'show') { if (!mods.has(name)) throw new Problem(`No mod called ${name}.`); return { code: mods.get(name)!.code }; }
      if (what === 'rm') { if (!mods.has(name)) throw new Problem(`No mod called ${name}.`); stopMod(name); send({ type: 'live:mod', name, code: null }); return { removed: name }; }
      if (what !== 'add') throw new Problem(`mod ${what}?`, 'mod list | add <name> <file.js> | show <name> | rm <name>');
      const old = mods.get(name)?.code;
      try { const { logs } = await startMod(name, String(p.code ?? '')); send({ type: 'live:mod', name, code: p.code }); d.workstation.note(`${by ? `${by}: ` : ''}mod ${name}`); return { running: name, logs: logs.length ? logs : undefined }; }
      catch (e) { stopMod(name); if (old) await startMod(name, old).catch(() => { }); throw e; }
    },
    async batch(_a, p, _f, by) {
      const list = p.commands;
      if (!Array.isArray(list) || !list.length) throw new Problem('No commands given.');
      const before = state(), results: any[] = [];
      batch = { before, label: p.label ?? `${list.length} changes` };
      try { for (const [i, c] of list.entries()) { try { if (['undo', 'redo', 'batch', 'env', 'reload'].includes(c.op)) throw new Problem(`${c.op} cannot be part of a batch.`); results.push(await run({ ...c, by }, true)); } catch (e: any) { throw new Problem(`Command ${i + 1} (${c.op} ${c.args?.join(' ') ?? ''}): ${e.message}`, `${e.hint ?? ''} Scene edits from this batch were taken back.`.trim(), e.extra); } } }
      catch (e) { await restore(before); throw e; }
      finally { const b = batch; batch = null; if (b && results.length === list.length && JSON.stringify(state()) !== JSON.stringify(before)) remember(before, b.label, by); }
      return { done: results.length, results: results.map((r) => (r?.id || r?.added || r?.removed ? { id: r.id, added: r.added, removed: r.removed } : r)) };
    },
    async refresh() { d.workstation.refresh(); return { refreshed: true }; },
    /** New stylesheets take over without a flash or a reload. */
    async restyle() {
      const links = [...document.querySelectorAll('link[rel=stylesheet]')] as HTMLLinkElement[];
      await Promise.all(links.map((l) => new Promise<void>((ok) => { const n = l.cloneNode() as HTMLLinkElement; n.href = `${l.href.split('?')[0]}?v=${Date.now()}`; n.onload = () => { l.remove(); ok(); }; n.onerror = () => { n.remove(); ok(); }; l.after(n); })));
      return { restyled: links.length };
    },
    reload() {
      d.saveNow();
      const g = living.body() ? avatar.getGroup() : null;
      try { sessionStorage.setItem(KEEP, JSON.stringify({ at: Date.now(), camera: camera.position.toArray(), target: controls.target.toArray(), fov: camera.fov, agent: g && { position: g.position.toArray(), yaw: g.rotation.y } })); } catch { /* start framed on the agent, then */ }
      setTimeout(() => location.reload(), 60);
      return { reloading: true };
    },
    errors: () => ({ errors }),
  };
  /** After a reload that a command asked for, carry on from the same view. */
  function restoreView(): void {
    let was: any = null;
    try { was = JSON.parse(sessionStorage.getItem(KEEP) ?? 'null'); sessionStorage.removeItem(KEEP); } catch { return; }
    if (!was || Date.now() - was.at > 60000) return;
    if (was.agent && living.body() && !living.seatId) { avatar.moveTo(new THREE.Vector3(...was.agent.position)); avatar.getGroup().rotation.set(0, was.agent.yaw, 0); d.workstation.agentMoved(); }
    camera.position.fromArray(was.camera); controls.target.fromArray(was.target); camera.fov = was.fov; camera.updateProjectionMatrix(); controls.update();
  }
  void ready.then(async () => { for (let i = 0; i < 100 && !living.body(); i++) await new Promise((ok) => setTimeout(ok, 100)); restoreView(); });
  const shotSpot = (id: string, c: THREE.Vector3) => { const t = things().find((x: any) => x.id === id), far = Math.max(1.8, Math.max(...(t?.size ?? [1])) * 1.8), dir = camera.position.clone().sub(c).setY(0).normalize(); return living.life.clear(c, c.clone().addScaledVector(dir, far).add(new THREE.Vector3(0, far * 0.45, 0))); };
  function moveObject(id: string, p: any): void {
    const o = d.sceneObjects.describe().find((x: any) => x.id === id)?.object;
    const item: any = {}, used = placing('', item, p, { position: o.position.toArray(), rotation: [0, THREE.MathUtils.radToDeg(o.rotation.y), 0], scale: o.scale.toArray() });
    const other = Object.keys(p).filter((k) => !used.includes(k) && !['color', 'visible'].includes(k));
    if (other.length) throw new Problem(`Something the agent spawned has no property "${other[0]}".`, 'at position x y z move turn scale color visible');
    d.sceneObjects.edit(id, { ...item, color: p.color != null ? color('color', p.color) : undefined, visible: p.visible });
  }

  async function run(msg: any, inside = false): Promise<any> {
    const fn = commands[msg.op];
    if (!fn) throw new Problem(`There is no command "${msg.op}".`, `Commands: ${Object.keys(commands).join(' ')}`);
    if (!inside && !['errors', 'reload', 'refresh'].includes(msg.op)) { await ready; await attaching; }
    const props = Object.fromEntries(Object.entries(msg.props ?? {}).map(([k, v]) => [k, ['text', 'code', 'name', 'label', 'url', 'texture'].includes(k) ? v : value(v)]));
    return fn(msg.args ?? [], props, msg.flags ?? {}, msg.by ?? '');
  }
  // One change at a time; looking around, and errands that take a while, do not wait their turn.
  let turn: Promise<any> = Promise.resolve();
  const CHANGES = new Set(['set', 'add', 'dup', 'rm', 'reset', 'undo', 'redo', 'css', 'batch', 'env', 'mod']);
  async function answer(msg: any): Promise<void> {
    let reply: any;
    try {
      if (CHANGES.has(msg.op)) { const mine = turn.then(() => run(msg)); turn = mine.catch(() => { }); reply = { ok: true, ...(await mine) }; }
      else reply = { ok: true, ...(await run(msg)) };
    } catch (e: any) { reply = { ok: false, error: String(e?.message ?? e), hint: e?.hint, ...(e?.extra ?? {}) }; if (!(e instanceof Problem)) console.warn('[live]', e); }
    send({ type: 'live:result', requestId: msg.requestId, result: reply });
  }

  return {
    edits, undo, redo, sceneLoaded, onServer,
    onConnected() { send({ type: 'live:hello', env: env.slug, visible: document.visibilityState === 'visible', headset: /OculusBrowser|Quest/i.test(navigator.userAgent) }); if (attachedFor) send({ type: 'live:load', env: env.slug }); },
    lookChanged: () => { if (attachedFor === env.info) edits.rebaseEnv(); },
    event,
    update(dt: number) { for (const [owner, set] of frames) for (const fn of set) try { fn(dt); } catch (e: any) { set.delete(fn); noteError(`${owner}: ${e.message}`); } },
  };
}
