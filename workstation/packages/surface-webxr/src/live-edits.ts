// @ts-nocheck
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { makeSky } from './workspace-environment.js';

/**
 * Edits on top of a loaded scene, made while it runs.
 *
 * Everything is described by one plain document (`doc`). `apply` makes the scene match it, so
 * undo, redo, saving, reloading and all-or-nothing batches are the same operation: swap the
 * document and apply. The scene's own files are never touched.
 *
 * Scenery arrives as meshes and instances shared by many things. Editing one thing first
 * lifts its parts out into a group of its own, and putting it back is just as exact.
 */

export interface Item {
  /** What it is made from: a named thing, a raw mesh of the scene, or something added. */
  from: 'thing' | 'mesh' | 'add';
  spec?: Record<string, any>;
  name?: string;
  position?: number[];
  /** Degrees. */
  rotation?: number[];
  scale?: number[];
  visible?: boolean;
  deleted?: boolean;
  /** Leave what stands on it where it is. */
  alone?: boolean;
  material?: Record<string, any>;
  light?: Record<string, any>;
  /** Height of a seat, for something an agent can sit on. */
  seat?: number;
}
export interface Doc {
  items: Record<string, Item>;
  materials: Record<string, Record<string, any>>;
  lights: Record<string, Record<string, any>>;
  env: Record<string, any>;
}
export const emptyDoc = (): Doc => ({ items: {}, materials: {}, lights: {}, env: {} });
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v));

interface Part { key: string; mesh: THREE.Mesh; instance: number; matrix: THREE.Matrix4; box: THREE.Box3; thing?: string; }
interface Live { group: THREE.Group; parts: Part[]; undo: Array<() => void>; spec: string; ready?: Promise<void>; own: Set<THREE.Material>; originals: Map<THREE.Mesh, any>; look: string; }

const MATERIAL_KEYS = ['color', 'tint', 'texture', 'repeat', 'roughness', 'metalness', 'opacity', 'emissive', 'emissiveIntensity', 'wireframe', 'doubleSided', 'flat'];
export const LIGHT_KEYS = ['color', 'intensity', 'range', 'angle', 'softness', 'position', 'target', 'visible', 'shadow'];
export const ENV_KEYS = ['exposure', 'background', 'sky', 'fog', 'fogNear', 'fogFar', 'reflections'];
export { MATERIAL_KEYS };

const SHAPES: Record<string, (s: number[]) => THREE.BufferGeometry> = {
  box: ([w, h, d]) => new THREE.BoxGeometry(w, h, d),
  sphere: ([w, h, d]) => new THREE.SphereGeometry(0.5, 48, 32).scale(w, h, d),
  cylinder: ([w, h, d]) => new THREE.CylinderGeometry(0.5, 0.5, 1, 48).scale(w, h, d),
  cone: ([w, h, d]) => new THREE.ConeGeometry(0.5, 1, 48).scale(w, h, d),
  capsule: ([w, h, d]) => new THREE.CapsuleGeometry(0.25, 0.5, 12, 32).scale(w * 2, h, d * 2),
  torus: ([w, h, d]) => new THREE.TorusGeometry(0.4, 0.1, 20, 64).rotateX(Math.PI / 2).scale(w, h / 0.2, d),
  plane: ([w, , d]) => new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2),
};
export const ADD_KINDS = [...Object.keys(SHAPES), 'text', 'image', 'model', 'light', 'spot', 'sun', 'group'];

export class LiveEdits {
  doc: Doc = emptyDoc();
  private root: THREE.Object3D | null = null;
  private parts: Part[] = [];
  private byThing = new Map<string, Part[]>();
  private live = new Map<string, Live>();
  private materials = new Map<string, Array<{ material: any; base: Record<string, any> }>>();
  private lightBase = new Map<string, any>();
  private envBase: any = null;
  private textures = new Map<string, Promise<THREE.Texture>>();
  private gltf = new GLTFLoader();
  /** Something that bodies walk on or around has moved. */
  onShapeChange: (() => void) | null = null;

  constructor(private scene: THREE.Scene, private renderer: THREE.WebGLRenderer, private env: any) {
    this.gltf.setMeshoptDecoder(MeshoptDecoder);
  }

  // ── Knowing the scene ─────────────────────────────────────────────────────

  /** A scene has loaded: forget the old one and read the new one's parts. */
  attach(): void {
    this.live.clear(); this.parts = []; this.byThing.clear(); this.materials.clear(); this.lightBase.clear();
    this.doc = emptyDoc();
    this.root = this.env.modelRoot ?? this.env.group;
    this.scene.fog = null;
    this.envBase = { exposure: this.renderer.toneMappingExposure, background: this.scene.background, fog: this.scene.fog, reflections: this.scene.environmentIntensity };
    if (!this.root) return;
    this.root.updateMatrixWorld(true);
    const inverse = this.root.matrixWorld.clone().invert();
    let n = 0;
    if (this.env.modelRoot) this.root.traverse((o: any) => {
      if (!o.isMesh) return;
      const index = n++;
      for (const m of [o.material].flat()) this.rememberMaterial(m);
      o.geometry.computeBoundingBox();
      const at = new THREE.Matrix4().multiplyMatrices(inverse, o.matrixWorld);
      const count = o.isInstancedMesh ? o.count : 1;
      for (let i = 0; i < count; i++) {
        const matrix = at.clone();
        if (o.isInstancedMesh) { const own = new THREE.Matrix4(); o.getMatrixAt(i, own); matrix.multiply(own); }
        this.parts.push({ key: o.isInstancedMesh ? `mesh:${index}.${i}` : `mesh:${index}`, mesh: o, instance: o.isInstancedMesh ? i : -1, matrix, box: o.geometry.boundingBox.clone().applyMatrix4(matrix) });
      }
    });
    // Each part belongs to the smallest named thing that holds it.
    const boxes = (this.env.info?.things ?? []).map((t: any) => ({ id: t.id, box: thingBox(t), volume: Math.max(0.01, t.size[0]) * Math.max(0.01, t.size[1]) * Math.max(0.01, t.size[2]) }))
      .sort((a, b) => a.volume - b.volume);
    for (const p of this.parts) {
      const owner = boxes.find((b) => b.box.containsBox(p.box));
      if (owner) { p.thing = owner.id; this.byThing.set(owner.id, [...(this.byThing.get(owner.id) ?? []), p]); }
    }
    // The bounds of a turned copy are looser than the ones the scene lists, so it can miss its
    // own box by a little: then take the parts of about that size in about that place.
    const volume = new Map(boxes.map((b) => [b.id, b.volume]));
    for (const t of this.env.info?.things ?? []) {
      if (this.byThing.has(t.id)) continue;
      const box = thingBox(t), own = this.parts.filter((p) => {
        if (p.thing && !(volume.get(p.thing)! > 3 * volume.get(t.id)!)) return false; // a stool may sit within the bounds of its bar
        const c = p.box.getCenter(new THREE.Vector3()), size = p.box.getSize(new THREE.Vector3()).toArray();
        return Math.hypot(c.x - t.position[0], c.z - t.position[2]) < 0.15 + Math.max(t.size[0], t.size[2]) * 0.2 && box.containsPoint(c) && size.every((v, i) => v < t.size[i] * 1.5 + 0.1);
      });
      if (own.length) { for (const p of own) { if (p.thing) this.byThing.set(p.thing, this.byThing.get(p.thing)!.filter((x) => x !== p)); p.thing = t.id; } this.byThing.set(t.id, own); }
    }
    this.env.group.traverse((o: any) => { if (o.isLight) this.lightBase.set(lightName(o), { light: o, color: o.color.clone(), intensity: o.intensity, distance: o.distance, angle: o.angle, penumbra: o.penumbra, position: o.position.clone(), target: o.target?.position.clone(), visible: o.visible, castShadow: o.castShadow }); });
  }

  private rememberMaterial(m: any): void {
    if (!m) return;
    const name = m.name || `material-${m.id}`;
    const list = this.materials.get(name) ?? [];
    if (!list.some((x) => x.material === m)) list.push({ material: m, base: grabMaterial(m) });
    this.materials.set(name, list);
  }

  materialNames(): string[] { return [...this.materials.keys()]; }
  lightNames(): string[] { return [...this.lightBase.keys()]; }
  light(name: string): any { return this.lightBase.get(name)?.light ?? null; }
  materialInfo(name: string): any {
    const list = this.materials.get(name);
    return list && { ...describeMaterial(list[0].material), usedBy: this.parts.filter((p) => [p.mesh.material].flat().some((m: any) => list.some((x) => x.material === m))).length };
  }
  part(key: string): Part | null { return this.parts.find((p) => p.key === key) ?? null; }
  group(id: string): THREE.Group | null { return this.live.get(id)?.group ?? null; }
  hasOwnParts(id: string): boolean { return this.byThing.has(id); }

  /** What was hit by a ray: the edited item it belongs to, or the scene part behind it. */
  identify(object: any, instanceId?: number): { item?: string; part?: Part; material?: string } {
    const material = [object.material].flat()[0]?.userData?.liveName ?? [object.material].flat()[0]?.name;
    for (let o = object; o; o = o.parent) if (o.userData?.liveId) return { item: o.userData.liveId, material };
    const part = this.parts.find((p) => p.mesh === object && (p.instance < 0 || p.instance === instanceId));
    return { part, material };
  }

  /** The named things as they are now, edits included. */
  things(list: any[]): any[] {
    if (!this.live.size && !Object.keys(this.doc.items).length) return list;
    const out: any[] = [];
    for (const t of list) {
      const item = this.doc.items[t.id], live = this.live.get(t.id);
      if (!item || !live) { if (!item?.deleted) out.push(t); continue; }
      if (item.deleted || item.visible === false) continue;
      out.push(this.asThing(t.id, item, live, t));
    }
    for (const [id, live] of this.live) {
      const item = this.doc.items[id];
      if (!item || list.some((t) => t.id === id) || item.deleted || item.visible === false || item.spec?.light) continue;
      const box = new THREE.Box3().setFromObject(live.group);
      if (!box.isEmpty()) out.push(this.asThing(id, item, live, { kind: 'object', ...(list.find((t) => t.id === item.spec?.copyOf) ?? {}), id, name: item.name ?? id }, box));
    }
    return out;
  }
  private asThing(id: string, item: Item, live: Live, base: any, box?: THREE.Box3): any {
    box ??= new THREE.Box3().setFromObject(live.group);
    const p = live.group.position, size = box.getSize(new THREE.Vector3()), yaw = live.group.rotation.y;
    const c = box.getCenter(new THREE.Vector3());
    const seat = item.seat ? { height: item.seat, yaw } : base.seat ? { height: base.seat.height * (item.scale?.[1] ?? 1), yaw: base.seat.yaw + yaw } : undefined;
    return { ...base, id, name: item.name ?? base.name, position: base.seat || seat ? [p.x, p.y, p.z] : [c.x, box.min.y, c.z], size: [size.x, size.y, size.z], ...(seat ? { seat } : {}) };
  }

  // ── Making the scene match the document ───────────────────────────────────

  async apply(next: Doc): Promise<void> {
    const before = this.doc;
    this.doc = copy(next);
    let shapes = false;
    for (const [id, live] of [...this.live]) if (!next.items[id]) { this.putBack(live); this.live.delete(id); shapes = true; }
    const waits: Promise<void>[] = [];
    for (const [id, item] of Object.entries(next.items)) {
      if (JSON.stringify(before.items[id]) === JSON.stringify(item) && this.live.has(id)) continue;
      const spec = JSON.stringify([item.from, item.spec, item.alone]);
      let live = this.live.get(id);
      if (live && live.spec !== spec) { this.putBack(live); this.live.delete(id); live = undefined; }
      if (!live) { live = item.from === 'add' ? this.build(id, item, spec) : this.lift(id, item, spec); this.live.set(id, live); }
      this.place(live, item);
      waits.push((live.ready ?? Promise.resolve()).then(() => this.dress(live!, item)));
      const moved = (i?: Item) => JSON.stringify([i?.position, i?.rotation, i?.scale, i?.deleted, i?.visible, i?.spec]);
      if (moved(before.items[id]) !== moved(item)) shapes = true;
    }
    for (const name of new Set([...Object.keys(before.materials), ...Object.keys(next.materials)])) {
      if (JSON.stringify(before.materials[name]) === JSON.stringify(next.materials[name])) continue;
      for (const { material, base } of this.materials.get(name) ?? []) { Object.assign(material, { ...base, color: base.color?.clone(), emissive: base.emissive?.clone() }); waits.push(this.paint(material, next.materials[name] ?? {})); }
    }
    for (const name of new Set([...Object.keys(before.lights), ...Object.keys(next.lights)])) this.setLight(name, next.lights[name] ?? {});
    this.applyEnv();
    await Promise.all(waits);
    if (shapes) this.onShapeChange?.();
  }

  /** Scene-wide look. Also called after the workspace resets it (toggling the environment, leaving VR). */
  applyEnv(): void {
    const e = this.doc.env, b = this.envBase;
    if (!b) return;
    this.renderer.toneMappingExposure = e.exposure ?? b.exposure;
    this.scene.environmentIntensity = e.reflections ?? b.reflections;
    this.scene.background = e.sky ? makeSky(((s: any[]) => ({ top: rgb(s[0]), horizon: rgb(s[1] ?? s[0]), ground: rgb(s[2] ?? s[1] ?? s[0]) }))([e.sky].flat())) : e.background != null ? new THREE.Color(e.background) : b.background;
    this.scene.fog = e.fog != null && e.fog !== false ? new THREE.Fog(new THREE.Color(e.fog === true ? '#888888' : e.fog), e.fogNear ?? 5, e.fogFar ?? 45) : b.fog;
  }
  /** The workspace set its own look; that is the new base to go back to. */
  rebaseEnv(): void {
    if (!this.envBase) return;
    this.envBase = { ...this.envBase, exposure: this.renderer.toneMappingExposure, background: this.scene.background, reflections: this.scene.environmentIntensity };
    this.applyEnv();
  }

  private setLight(name: string, p: any): void {
    const b = this.lightBase.get(name);
    if (!b) return;
    const l = b.light;
    l.color.copy(p.color != null ? new THREE.Color(p.color) : b.color);
    l.intensity = p.intensity ?? b.intensity;
    if (b.distance !== undefined) l.distance = p.range ?? b.distance;
    if (b.angle !== undefined) { l.angle = p.angle != null ? THREE.MathUtils.degToRad(p.angle) : b.angle; l.penumbra = p.softness ?? b.penumbra; }
    l.position.copy(p.position ? new THREE.Vector3(...p.position) : b.position);
    if (b.target) l.target.position.copy(p.target ? new THREE.Vector3(...p.target) : b.target);
    l.visible = p.visible ?? b.visible;
    if (p.shadow !== undefined || b.castShadow !== undefined) l.castShadow = p.shadow ?? b.castShadow;
  }

  private place(live: Live, item: Item): void {
    const g = live.group;
    if (item.position) g.position.set(...(item.position as [number, number, number]));
    const r = item.rotation ?? [0, 0, 0];
    g.rotation.set(THREE.MathUtils.degToRad(r[0]), THREE.MathUtils.degToRad(r[1]), THREE.MathUtils.degToRad(r[2]), 'YXZ');
    g.scale.set(...((item.scale ?? [1, 1, 1]) as [number, number, number]));
    g.visible = !item.deleted && item.visible !== false;
    g.updateMatrixWorld(true);
  }

  private async dress(live: Live, item: Item): Promise<void> {
    const look = JSON.stringify([item.material, item.light]);
    if (look === live.look) return;
    live.look = look;
    const jobs: Promise<void>[] = [];
    for (const m of live.own) m.dispose();
    live.own.clear();
    live.group.traverse((o: any) => {
      if (o.isLight && item.light) {
        const p = item.light;
        if (p.color != null) o.color.set(p.color);
        if (p.intensity != null) o.intensity = p.intensity;
        if (p.range != null && 'distance' in o) o.distance = p.range;
        if (p.angle != null && 'angle' in o) o.angle = THREE.MathUtils.degToRad(p.angle);
        if (p.softness != null && 'penumbra' in o) o.penumbra = p.softness;
        if (p.shadow != null) o.castShadow = Boolean(p.shadow);
      }
      if (!o.isMesh) return;
      if (!live.originals.has(o)) live.originals.set(o, o.material);
      const original = live.originals.get(o);
      if (!item.material || !Object.keys(item.material).length) { o.material = original; return; }
      const dressed = [original].flat().map((m: any) => {
        const c = m.clone();
        c.userData = { ...m.userData, liveName: m.name };
        live.own.add(c);
        jobs.push(this.paint(c, item.material!));
        return c;
      });
      o.material = Array.isArray(original) ? dressed : dressed[0];
    });
    await Promise.all(jobs);
  }

  /** `color` paints over the texture; `tint` colors what is already there. */
  private async paint(m: any, p: Record<string, any>): Promise<void> {
    if (p.tint != null && m.color) m.color.set(p.tint);
    if (p.color != null && m.color) { m.color.set(p.color); if (!m.userData?.keepMap) m.map = null; }
    if (p.flat) for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'bumpMap']) if (k in m) m[k] = null;
    if (p.roughness != null && 'roughness' in m) m.roughness = p.roughness;
    if (p.metalness != null && 'metalness' in m) m.metalness = p.metalness;
    if (p.emissive != null && m.emissive) { m.emissive.set(p.emissive); if (p.emissiveIntensity == null) m.emissiveIntensity = 1; m.emissiveMap = null; }
    if (p.emissiveIntensity != null && 'emissiveIntensity' in m) m.emissiveIntensity = p.emissiveIntensity;
    if (p.opacity != null) { m.opacity = p.opacity; m.transparent = p.opacity < 1; m.depthWrite = p.opacity >= 1; }
    if (p.wireframe != null) m.wireframe = Boolean(p.wireframe);
    if (p.doubleSided != null) m.side = p.doubleSided ? THREE.DoubleSide : THREE.FrontSide;
    m.needsUpdate = true;
    if (p.texture) {
      const t = (await this.texture(p.texture)).clone();
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      const r = [p.repeat ?? 1].flat();
      t.repeat.set(r[0], r[1] ?? r[0]);
      t.needsUpdate = true;
      m.map = t;
      if (p.color == null && p.tint == null) m.color?.set('#ffffff');
      m.needsUpdate = true;
    }
  }
  private texture(url: string): Promise<THREE.Texture> {
    let t = this.textures.get(url);
    if (!t) {
      t = new THREE.TextureLoader().loadAsync(url).then((x) => { x.colorSpace = THREE.SRGBColorSpace; x.anisotropy = 8; return x; }).catch(() => { this.textures.delete(url); throw new Error(`could not load the picture ${url}`); });
      this.textures.set(url, t);
    }
    return t;
  }

  // ── Lifting and building ──────────────────────────────────────────────────

  /** Where an unedited thing or mesh has its pivot. */
  pivot(id: string, item: Pick<Item, 'from' | 'spec'>): number[] | null {
    const source = item.spec?.copyOf ?? id;
    if (item.from === 'thing') return this.env.info?.things?.find((t: any) => t.id === source)?.position.slice() ?? null;
    const box = this.part(source)?.box;
    if (!box) return null;
    const c = box.getCenter(new THREE.Vector3());
    return [c.x, box.min.y, c.z];
  }

  private lift(id: string, item: Item, spec: string): Live {
    const pivot = this.pivot(id, item);
    if (!pivot) throw new Error(`"${id}" is not part of this scene`);
    const group = new THREE.Group();
    group.name = id; group.userData.liveId = id;
    const live: Live = { group, parts: [], undo: [], spec, own: new Set(), originals: new Map(), look: 'null' };
    const home = new THREE.Matrix4().makeTranslation(pivot[0], pivot[1], pivot[2]), toHome = home.clone().invert();
    // A copy is made of the same parts, and leaves the original where it is.
    const source = item.spec?.copyOf ?? id, isCopy = source !== id;
    let parts = item.from === 'mesh' ? [this.part(source)!] : [...(this.byThing.get(source) ?? [])];
    if (item.from === 'thing' && !item.alone) parts.push(...this.standingOn(source));
    const taken = new Set([...this.live.values()].flatMap((l) => l.parts));
    if (!isCopy) parts = parts.filter((p) => !taken.has(p));
    for (const p of parts) {
      const m = new THREE.Mesh(p.mesh.geometry, p.mesh.material);
      m.matrixAutoUpdate = false;
      m.matrix.multiplyMatrices(toHome, p.matrix);
      m.receiveShadow = p.mesh.receiveShadow; m.castShadow = p.mesh.castShadow;
      group.add(m);
      if (isCopy) continue;
      live.parts.push(p);
      if (p.instance >= 0) {
        const mesh = p.mesh as THREE.InstancedMesh, own = new THREE.Matrix4();
        mesh.getMatrixAt(p.instance, own);
        mesh.setMatrixAt(p.instance, new THREE.Matrix4().makeScale(0, 0, 0).setPosition(0, -500, 0));
        mesh.instanceMatrix.needsUpdate = true;
        live.undo.push(() => { mesh.setMatrixAt(p.instance, own); mesh.instanceMatrix.needsUpdate = true; });
      } else { p.mesh.visible = false; live.undo.push(() => { p.mesh.visible = true; }); }
    }
    // Part of a bigger mesh: cut out the triangles inside its box.
    if (!parts.length && item.from === 'thing') this.cut(source, toHome, live, isCopy);
    if (!group.children.length) throw new Error(`"${id}" is built into the walls or floor and cannot be separated. Change its material instead (specter live at "${id}")`);
    group.position.set(pivot[0], pivot[1], pivot[2]);
    this.root!.add(group);
    return live;
  }

  /** Small parts resting on top of a thing: they go where it goes. */
  private standingOn(id: string): Part[] {
    const t = this.env.info?.things?.find((x: any) => x.id === id);
    if (!t || t.size[1] < 0.3 || Math.max(t.size[0], t.size[2]) > 4) return [];
    const top = t.position[1] + t.size[1], b = thingBox(t);
    return this.parts.filter((p) => p.thing !== id && p.box.min.y > top - 0.08 && p.box.min.y < top + 0.45 && p.box.min.x > b.min.x && p.box.max.x < b.max.x && p.box.min.z > b.min.z && p.box.max.z < b.max.z && p.box.max.y - p.box.min.y < 0.7);
  }

  /**
   * Where something about `half` meters wide can stand on a thing: its largest level (the
   * tabletop, not the bottle on it), clear of what is already there, nearest the middle.
   */
  restingPlace(t: { id: string; position: number[]; size: number[]; seat?: any }, half = 0.12, moving?: string): THREE.Vector3 {
    const [w, h, d] = t.size, [x0, y0, z0] = t.position, fallback = new THREE.Vector3(x0, y0 + h, z0);
    const box = new THREE.Box3(new THREE.Vector3(x0 - w / 2, y0, z0 - d / 2), new THREE.Vector3(x0 + w / 2, y0 + h, z0 + d / 2));
    if (!this.root) return fallback;
    const taken = new Set([...this.live.values()].flatMap((l) => l.parts)), meshes: THREE.Mesh[] = [];
    const reach = thingBox(t); // and what stands on it
    reach.max.y += 0.7;
    const v = new THREE.Vector3();
    for (const p of this.parts) {
      if (taken.has(p) || !reach.intersectsBox(p.box)) continue;
      let geometry = p.mesh.geometry;
      if (!reach.containsBox(p.box)) { // part of a bigger mesh: only the triangles here
        const index = geometry.index, inside: number[] = [];
        if (!index) continue;
        const near = Array.from({ length: geometry.attributes.position.count }, (_, i) => reach.containsPoint(v.fromBufferAttribute(geometry.attributes.position as any, i).applyMatrix4(p.matrix)));
        for (let i = 0; i < index.count; i += 3) { const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2); if (near[a] && near[b] && near[c]) inside.push(a, b, c); }
        if (!inside.length) continue;
        geometry = new THREE.BufferGeometry().setAttribute('position', geometry.attributes.position).setIndex(inside);
      }
      const m = new THREE.Mesh(geometry, p.mesh.material);
      m.matrixWorld.multiplyMatrices(this.root.matrixWorld, p.matrix);
      meshes.push(m);
    }
    for (const [id, live] of this.live) {
      if (id === moving || !live.group.visible || !reach.intersectsBox(new THREE.Box3().setFromObject(live.group))) continue;
      live.group.updateWorldMatrix(true, true);
      live.group.traverse((o: any) => { if (o.isMesh) meshes.push(o); });
    }
    const n = 15, ray = new THREE.Raycaster(), down = new THREE.Vector3(0, -1, 0), size = box.getSize(new THREE.Vector3());
    const spots: Array<{ x: number; z: number; y: number }> = [];
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const x = box.min.x + (size.x * (i + 0.5)) / n, z = box.min.z + (size.z * (j + 0.5)) / n;
      ray.set(new THREE.Vector3(x, reach.max.y + 0.01, z), down);
      ray.far = reach.max.y - y0 - Math.min(0.05, h / 2); // not the floor under it
      const hit = ray.intersectObjects(meshes, false)[0];
      if (hit) spots.push({ x, z, y: hit.point.y });
    }
    const near = (y: number) => spots.filter((s) => Math.abs(s.y - y) < (t.seat ? 0.05 : 0.02));
    const seat = t.seat?.height && y0 + t.seat.height;
    const level = seat && near(seat).length ? seat : spots.reduce<number | null>((best, s) => (best == null || near(s.y).length > near(best).length ? s.y : best), null);
    if (level == null) return fallback;
    const free = near(level).map((s) => ({ ...s, off: Math.hypot(s.x - t.position[0], s.z - t.position[2]) })).sort((a, b) => a.off - b.off);
    const clear = free.find((s) => Math.abs(s.x - fallback.x) + half <= size.x / 2 && Math.abs(s.z - fallback.z) + half <= size.z / 2
      && !spots.some((o) => o.y > level + (t.seat ? 0.05 : 0.02) && Math.abs(o.x - s.x) < half + size.x / n / 2 && Math.abs(o.z - s.z) < half + size.z / n / 2));
    // An empty top takes it in the very middle.
    const s = clear ?? free[0], middle = s.off < Math.max(size.x, size.z) / n;
    return new THREE.Vector3(middle ? fallback.x : s.x, s.y, middle ? fallback.z : s.z);
  }

  private cut(id: string, toHome: THREE.Matrix4, live: Live, isCopy = false): void {
    const t = this.env.info.things.find((x: any) => x.id === id), box = thingBox(t);
    const v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    for (const p of this.parts) {
      if (p.instance >= 0 || !p.mesh.visible || !box.intersectsBox(p.box)) continue;
      const g = p.mesh.geometry, index = g.index;
      if (!index) continue;
      const inside: number[] = [], full = (g.userData.fullIndex ??= index.array.slice()), old = index.array.slice();
      for (let i = 0; i < index.count; i += 3) {
        for (let k = 0; k < 3; k++) v[k].fromBufferAttribute(g.attributes.position as any, full[i + k]).applyMatrix4(p.matrix);
        if (v.every((x) => box.containsPoint(x))) { inside.push(full[i], full[i + 1], full[i + 2]); if (!isCopy) { index.setX(i + 1, full[i]); index.setX(i + 2, full[i]); } }
      }
      if (!inside.length) continue;
      if (!isCopy) { index.needsUpdate = true; live.undo.push(() => { (index.array as any).set(old); index.needsUpdate = true; }); }
      const own = new THREE.BufferGeometry();
      for (const [k, a] of Object.entries(g.attributes)) own.setAttribute(k, a as any);
      own.setIndex(inside);
      const m = new THREE.Mesh(own, p.mesh.material);
      m.matrixAutoUpdate = false;
      m.matrix.multiplyMatrices(toHome, p.matrix);
      m.receiveShadow = true;
      live.group.add(m);
    }
  }

  private putBack(live: Live): void {
    for (const u of live.undo.reverse()) u();
    for (const m of live.own) m.dispose();
    live.group.removeFromParent();
  }

  private build(id: string, item: Item, spec: string): Live {
    const s = item.spec ?? {}, group = new THREE.Group();
    group.name = id; group.userData.liveId = id;
    const live: Live = { group, parts: [], undo: [], spec, own: new Set(), originals: new Map(), look: 'null' };
    const size = [s.size ?? 1].flat(), dims = [size[0], size[1] ?? size[0], size[2] ?? size[0]];
    const add = (o: THREE.Object3D) => { o.traverse((x: any) => { if (x.isMesh) { x.castShadow = true; x.receiveShadow = true; } }); group.add(o); };
    if (SHAPES[s.kind]) {
      const g = SHAPES[s.kind](dims);
      g.computeBoundingBox();
      g.translate(0, -g.boundingBox!.min.y + (s.kind === 'plane' ? 0.005 : 0), 0); // stands on the ground
      add(new THREE.Mesh(g, new THREE.MeshStandardMaterial({ name: `${id}`, color: '#d8dade', roughness: 0.6, metalness: 0, side: s.kind === 'plane' ? THREE.DoubleSide : THREE.FrontSide })));
    } else if (s.kind === 'text') {
      add(textMesh(String(s.text ?? ''), size[0] === 1 && s.size == null ? 0.2 : size[0], s.background));
    } else if (s.kind === 'image') {
      live.ready = this.texture(s.url).then((t) => {
        const w = s.size == null ? 1 : size[0], h = (w * t.image.height) / t.image.width;
        add(new THREE.Mesh(new THREE.PlaneGeometry(w, h).translate(0, h / 2, 0), new THREE.MeshBasicMaterial({ map: t, side: THREE.DoubleSide, transparent: true, toneMapped: false })));
      });
    } else if (s.kind === 'model') {
      live.ready = this.model(s.url).then((o) => {
        const box = new THREE.Box3().setFromObject(o), dim = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
        const k = s.height ? s.height / (dim.y || 1) : 1, holder = new THREE.Group();
        o.position.sub(new THREE.Vector3(c.x, box.min.y, c.z));
        holder.scale.setScalar(k);
        holder.add(o);
        add(holder);
        group.updateMatrixWorld(true);
        this.onShapeChange?.();
      });
    } else if (['light', 'spot', 'sun'].includes(s.kind)) {
      const l: any = s.kind === 'spot' ? new THREE.SpotLight('#ffffff', 30, 12, 0.7, 0.4, 1.6) : s.kind === 'sun' ? new THREE.DirectionalLight('#ffffff', 2) : new THREE.PointLight('#ffffff', 12, 10, 1.6);
      group.add(l);
      if (l.target) { l.target.position.set(0, -1, 0); group.add(l.target); }
    } else if (s.kind !== 'group') throw new Error(`unknown kind "${s.kind}". Choose one of: ${ADD_KINDS.join(', ')}`);
    (this.root ?? this.scene).add(group);
    return live;
  }

  private async model(url: string): Promise<THREE.Object3D> {
    try {
      if (/\.fbx(\?|$)/i.test(url)) return await new FBXLoader().loadAsync(url);
      return (await this.gltf.loadAsync(url)).scene;
    } catch (e: any) { throw new Error(`could not load the model ${url}: ${e?.message ?? e}`); }
  }
}

export function thingBox(t: any): THREE.Box3 {
  const grow = 0.03 + Math.max(t.size[0], t.size[2]) * 0.02;
  return new THREE.Box3(new THREE.Vector3(t.position[0] - t.size[0] / 2 - grow, t.position[1] - 0.04, t.position[2] - t.size[2] / 2 - grow), new THREE.Vector3(t.position[0] + t.size[0] / 2 + grow, t.position[1] + t.size[1] + 0.04, t.position[2] + t.size[2] / 2 + grow));
}
const rgb = (c: any) => new THREE.Color(c).toArray();
export const lightName = (o: any) => (o.isHemisphereLight ? 'hemisphere' : o.name === 'env-ambient' ? 'ambient' : o.name.replace(/^env-light:/, '')) || o.type;
function grabMaterial(m: any) {
  const base: Record<string, any> = {};
  for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'bumpMap', 'emissiveMap', 'roughness', 'metalness', 'emissiveIntensity', 'opacity', 'transparent', 'depthWrite', 'wireframe', 'side']) if (k in m) base[k] = m[k];
  base.color = m.color?.clone(); base.emissive = m.emissive?.clone();
  return base;
}
export function describeMaterial(m: any) {
  const r = (n: any) => (typeof n === 'number' ? Math.round(n * 100) / 100 : undefined);
  return { name: m.userData?.liveName || m.name, color: m.color && `#${m.color.getHexString()}`, texture: Boolean(m.map), roughness: r(m.roughness), metalness: r(m.metalness), opacity: m.opacity < 1 ? r(m.opacity) : undefined, emissive: m.emissive && m.emissive.getHex() ? `#${m.emissive.getHexString()}` : undefined };
}
function textMesh(text: string, height: number, background?: string): THREE.Mesh {
  const lines = text.split(/\\n|\n/), c = document.createElement('canvas'), x = c.getContext('2d')!, px = 128, font = `600 ${px}px Inter, system-ui, sans-serif`;
  x.font = font;
  const pad = 32, w = Math.ceil(Math.max(...lines.map((l) => x.measureText(l).width))) + pad * 2, h = Math.ceil(lines.length * px * 1.25) + pad * 2;
  const fit = Math.min(1, 4096 / Math.max(w, h));
  c.width = Math.ceil(w * fit); c.height = Math.ceil(h * fit);
  x.scale(fit, fit);
  if (background) { x.fillStyle = background; x.fillRect(0, 0, w, h); }
  x.font = font; x.fillStyle = '#fff'; x.textAlign = 'center'; x.textBaseline = 'middle';
  lines.forEach((l, i) => x.fillText(l, w / 2, pad + (i + 0.5) * px * 1.25));
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  const k = height / px;
  const m = new THREE.MeshBasicMaterial({ map: t, transparent: true, side: THREE.DoubleSide, toneMapped: false });
  m.userData.keepMap = true;
  return new THREE.Mesh(new THREE.PlaneGeometry(w * k, h * k).translate(0, (h * k) / 2, 0), m);
}
