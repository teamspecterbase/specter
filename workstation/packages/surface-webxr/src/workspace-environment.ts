// @ts-nocheck
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import type { SceneLights } from './scene-setup.js';

/**
 * A loadable 3D environment (a room, a street, a stage) served from the
 * workstation's `environments/` folder. Each environment is a directory with an
 * `environment.json` (lights, spawn points, named prop anchors) and an optional
 * glTF model. Environments show on the desktop and in VR; passthrough hides
 * them so the agent stands in the user's real room.
 */

export interface EnvironmentAnchor { name: string; category?: string; position: [number, number, number]; }
export interface EnvironmentInfo {
  slug: string;
  name: string;
  description?: string;
  model?: string | null;
  background?: [number, number, number];
  ambient?: { color: [number, number, number]; energy: number };
  lights?: Array<any>;
  spawn?: { viewer?: { position: number[]; yaw?: number }; agent?: { position: number[]; yaw?: number } };
  anchors?: EnvironmentAnchor[];
  grid?: boolean;
  /** Vertical sky gradient (linear RGB). Falls back to the flat `background`. */
  sky?: { top: number[]; horizon: number[]; ground: number[] };
  hemisphere?: { sky: number[]; ground: number[]; energy: number };
  exposure?: number;
  reflections?: number;
  credit?: string;
  license?: string;
}

export function makeSky(sky: NonNullable<EnvironmentInfo['sky']>): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = 4; c.height = 512;
  const ctx = c.getContext('2d')!;
  const css = (v: number[]) => `#${new THREE.Color(v[0], v[1], v[2]).getHexString()}`;
  const g = ctx.createLinearGradient(0, 0, 0, 512);
  g.addColorStop(0, css(sky.top));
  g.addColorStop(0.32, css(sky.top));
  g.addColorStop(0.5, css(sky.horizon));
  g.addColorStop(0.53, css(sky.ground));
  g.addColorStop(1, css(sky.ground));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 4, 512);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.mapping = THREE.EquirectangularReflectionMapping;
  return tex;
}

const STORAGE_KEY = 'ws:environment:v2';

export class WorkspaceEnvironment {
  private scene: THREE.Scene;
  private lights: SceneLights;
  private renderer: THREE.WebGLRenderer;
  private group = new THREE.Group();
  private loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  private sky: THREE.Texture | null = null;
  private sun: THREE.DirectionalLight | null = null;
  private groundRay = new THREE.Raycaster();
  private baseLights: Array<{ light: THREE.Light; intensity: number }> = [];
  private savedBackground: any = undefined;
  private loadToken = 0;
  private xrMode: 'none' | 'vr' | 'passthrough' = 'none';
  private userHidden = false;

  info: EnvironmentInfo | null = null;
  /** The loaded scenery itself, without lights or grid. */
  modelRoot: THREE.Object3D | null = null;
  loading = false;
  /** Show the environment around you in VR (passthrough always hides it). */
  showInVR = true;
  onChange: ((info: EnvironmentInfo | null) => void) | null = null;

  constructor(scene: THREE.Scene, lights: SceneLights, renderer: THREE.WebGLRenderer) {
    this.scene = scene;
    this.lights = lights;
    this.renderer = renderer;
    this.group.name = 'workspace-environment';
    scene.add(this.group);
    for (const l of [lights.key, lights.fill, lights.rim, lights.hemi, lights.ambient]) {
      if (l) this.baseLights.push({ light: l, intensity: l.intensity });
    }
  }

  get slug(): string { return this.info?.slug ?? ''; }
  get hasModel(): boolean { return Boolean(this.info?.model); }
  get anchors(): EnvironmentAnchor[] { return this.info?.anchors ?? []; }

  static savedChoice(): string | null {
    try { return localStorage.getItem(STORAGE_KEY); } catch { return null; }
  }

  async list(): Promise<Array<{ slug: string; name: string; description: string; hasModel: boolean; anchors: number }>> {
    try {
      const res = await fetch('/api/environments');
      if (!res.ok) return [];
      return (await res.json()).environments ?? [];
    } catch { return []; }
  }

  async load(slug: string): Promise<EnvironmentInfo | null> {
    const token = ++this.loadToken;
    this.loading = true;
    let info: EnvironmentInfo;
    try {
      const res = await fetch(`/environments/${encodeURIComponent(slug)}/environment.json`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      info = { ...(await res.json()), slug };
    } catch (err) {
      console.warn(`[environment] "${slug}" unavailable:`, err);
      this.loading = false;
      return null;
    }
    let model: THREE.Object3D | null = null;
    if (info.model) {
      try {
        const gltf = await this.loader.loadAsync(`/environments/${encodeURIComponent(slug)}/${info.model}`);
        model = gltf.scene;
      } catch (err) {
        console.warn(`[environment] model for "${slug}" failed to load:`, err);
      }
    }
    if (token !== this.loadToken) return null;
    this.clear();
    this.info = info;
    this.modelRoot = model;
    if (model) {
      model.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) {
          (o as THREE.Mesh).receiveShadow = true;
          (o as THREE.Mesh).castShadow = false;
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          for (const m of mats) if (m && 'envMapIntensity' in m) m.envMapIntensity = 0.35;
        }
      });
      this.group.add(model);
    }
    this.addLights(info);
    this.applyLook();
    try { localStorage.setItem(STORAGE_KEY, slug); } catch { /* private mode */ }
    this.loading = false;
    this.onChange?.(info);
    return info;
  }

  private addLights(info: EnvironmentInfo) {
    let shadows = 0;
    for (const def of info.lights ?? []) {
      const color = new THREE.Color(def.color?.[0] ?? 1, def.color?.[1] ?? 1, def.color?.[2] ?? 1);
      const energy = Number(def.energy ?? 1);
      const range = Number(def.range ?? 6);
      let light: THREE.Light;
      if (def.type === 'SpotLight3D') {
        const spot = new THREE.SpotLight(color, energy * 6, range * 1.5, THREE.MathUtils.degToRad(def.angle ?? 45), 0.4, 1.6);
        const dir = new THREE.Vector3(...(def.direction ?? [0, -1, 0]));
        spot.target.position.set(def.position[0] + dir.x, def.position[1] + dir.y, def.position[2] + dir.z);
        this.group.add(spot.target);
        light = spot;
      } else if (def.type === 'DirectionalLight3D') {
        const sun = new THREE.DirectionalLight(color, energy);
        const dir = new THREE.Vector3(...(def.direction ?? [-0.4, -1, -0.3])).normalize();
        sun.userData.direction = dir;
        def.position = def.position ?? dir.clone().multiplyScalar(-10).toArray();
        const cam = sun.shadow.camera;
        cam.left = cam.bottom = -4; cam.right = cam.top = 4; cam.near = 0.5; cam.far = 24;
        cam.updateProjectionMatrix();
        this.group.add(sun.target);
        this.sun = sun;
        light = sun;
      } else {
        light = new THREE.PointLight(color, energy * 5, range * 1.6, 1.6);
      }
      light.position.set(def.position[0], def.position[1], def.position[2]);
      light.name = `env-light:${def.name ?? ''}`;
      if (def.shadow && shadows < 2 && (light as any).shadow) {
        light.castShadow = true;
        const size = def.type === 'DirectionalLight3D' ? 2048 : 512;
        (light as any).shadow.mapSize.set(size, size);
        (light as any).shadow.bias = def.type === 'DirectionalLight3D' ? -0.0006 : -0.002;
        shadows++;
      }
      this.group.add(light);
    }
    if (info.hemisphere) {
      const h = info.hemisphere;
      this.group.add(new THREE.HemisphereLight(new THREE.Color(...h.sky), new THREE.Color(...h.ground), h.energy));
    }
    if (info.ambient) {
      const amb = new THREE.AmbientLight(new THREE.Color(...info.ambient.color), (info.ambient.energy ?? 0.4) * 0.9);
      amb.name = 'env-ambient';
      this.group.add(amb);
    }
  }

  /** Scene lighting and background for the current environment and view mode. */
  /** Called after this resets background, exposure and reflections. */
  onLook: (() => void) | null = null;
  private applyLook() { this.resetLook(); this.onLook?.(); }
  private resetLook() {
    const info = this.info;
    const withModel = Boolean(info?.model) && this.group.visible;
    for (const { light, intensity } of this.baseLights) {
      light.intensity = withModel ? intensity * 0.12 : intensity;
    }
    if (this.lights.key) this.lights.key.castShadow = !withModel;
    this.scene.environmentIntensity = withModel ? info?.reflections ?? 0.3 : 1;
    const stage = this.scene.getObjectByName('ground-stage');
    if (stage && this.xrMode === 'none') stage.visible = !withModel || this.gridForced;
    if (this.xrMode === 'passthrough') return;
    if (withModel && info?.background) {
      this.scene.background = this.skyOrColor(info);
      this.renderer.toneMappingExposure = info.exposure ?? 1.0;
    } else if (info?.background && info.grid) {
      this.scene.background = new THREE.Color(info.background[0], info.background[1], info.background[2]);
      this.renderer.toneMappingExposure = 0.95;
    }
  }

  private skyOrColor(info: EnvironmentInfo): any {
    if (!info.sky) return new THREE.Color(...(info.background as [number, number, number]));
    return (this.sky ??= makeSky(info.sky));
  }

  /** Keep the (small, sharp) directional shadow centred on the agent. */
  followShadow(position: THREE.Vector3) {
    if (!this.sun?.castShadow) return;
    this.group.worldToLocal(this.sun.target.position.copy(position));
    this.sun.position.copy(this.sun.target.position).addScaledVector(this.sun.userData.direction, -12);
  }

  /** Height of the walkable surface under a point, or null when there is none. */
  groundHeight(x: number, z: number, from = 1.6): number | null {
    if (!this.hasModel || !this.group.visible) return null;
    this.groundRay.set(new THREE.Vector3(x, from, z), new THREE.Vector3(0, -1, 0));
    this.groundRay.far = from + 3;
    const hit = this.groundRay.intersectObject(this.group, true)[0];
    return hit ? hit.point.y : null;
  }

  gridForced = false;

  setGridVisible(visible: boolean) {
    this.gridForced = visible && this.hasModel;
    const stage = this.scene.getObjectByName('ground-stage');
    if (stage && this.xrMode === 'none') stage.visible = visible;
  }

  /** Hide or show the environment from the desktop viewport. */
  setVisible(visible: boolean) {
    this.userHidden = !visible;
    this.group.visible = visible && this.xrMode !== 'passthrough' && !(this.xrMode === 'vr' && !this.showInVR);
    this.applyLook();
  }

  get visible(): boolean { return this.group.visible; }

  private savedPlacement: { position: THREE.Vector3; rotation: number } | null = null;

  onXRStart(mode: 'vr' | 'passthrough', camera?: THREE.Camera) {
    this.xrMode = mode;
    this.savedBackground = this.scene.background;
    const show = mode === 'vr' && this.showInVR && !this.userHidden;
    this.group.visible = show;
    if (show && camera) {
      // A headset session starts with you at the origin, facing -Z. Move the room so you
      // start where the desktop camera stood, facing the same way.
      const pos = camera.getWorldPosition(new THREE.Vector3());
      const dir = camera.getWorldDirection(new THREE.Vector3());
      const yaw = Math.atan2(-dir.x, -dir.z);
      const ground = this.groundHeight(pos.x, pos.z, pos.y) ?? 0;
      this.savedPlacement = { position: this.group.position.clone(), rotation: this.group.rotation.y };
      this.group.rotation.y = -yaw;
      const floorPos = new THREE.Vector3(pos.x, 0, pos.z).applyAxisAngle(new THREE.Vector3(0, 1, 0), -yaw);
      this.group.position.set(-floorPos.x, -ground, -floorPos.z);
    }
    if (show && this.info?.background) {
      this.scene.background = this.skyOrColor(this.info);
    } else {
      this.scene.background = null;
    }
    for (const { light, intensity } of this.baseLights) light.intensity = show && this.hasModel ? intensity * 0.12 : intensity;
  }

  onXREnd() {
    this.xrMode = 'none';
    if (this.savedPlacement) {
      this.group.position.copy(this.savedPlacement.position);
      this.group.rotation.y = this.savedPlacement.rotation;
      this.savedPlacement = null;
    }
    this.group.visible = !this.userHidden;
    if (this.savedBackground !== undefined) this.scene.background = this.savedBackground;
    this.applyLook();
  }

  /** Background the desktop should restore after a headset session. */
  desktopBackground(): any {
    return this.savedBackground;
  }

  private clear() {
    this.modelRoot = null;
    for (const child of [...this.group.children]) {
      this.group.remove(child);
      child.traverse((o: any) => {
        o.geometry?.dispose?.();
        const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
        for (const m of mats) {
          for (const key of Object.keys(m)) if (m[key]?.isTexture) m[key].dispose();
          m.dispose?.();
        }
        o.shadow?.map?.dispose?.();
      });
    }
    this.info = null;
    this.sun = null;
    this.sky?.dispose();
    this.sky = null;
  }
}
