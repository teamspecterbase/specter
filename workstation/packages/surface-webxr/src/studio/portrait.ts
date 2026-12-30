import * as THREE from 'three';

/**
 * The agent, live, in a small picture of its own. It is the same body that stands in the scene,
 * drawn once more on the scene's own canvas (which the editor covers) with its own lights and
 * nothing around it, and copied out before the browser shows anything.
 */
const LAYER = 7;

interface View { canvas: HTMLCanvasElement; closeness: number }

export class Portrait {
  private views: View[] = [];
  /** Head and shoulders, for the side of the editor. */
  readonly face = this.view('st-portrait', 1);
  /** The whole body, for the page about it. */
  readonly full = this.view('st-portrait', 0);
  private camera = new THREE.PerspectiveCamera(26, 1, 0.05, 60);
  private lights = new THREE.Group();
  private background = new THREE.Color('#0E0F11');
  private frame = 0;
  private last = 0;
  private turn = 0.35;
  private seen: THREE.Object3D | null = null;
  private box = new THREE.Box3();
  private measured = 0;
  private height = 1.7;
  private size = '';

  /** A canvas that can be dragged to turn the agent around. */
  private view(name: string, closeness: number): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    canvas.className = name;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'The agent, live. Drag to turn.');
    let from: { x: number; turn: number } | null = null;
    canvas.addEventListener('pointerdown', (e) => { from = { x: e.clientX, turn: this.turn }; canvas.setPointerCapture(e.pointerId); });
    canvas.addEventListener('pointermove', (e) => { if (from) this.turn = from.turn - (e.clientX - from.x) * 0.011; });
    for (const end of ['pointerup', 'pointercancel']) canvas.addEventListener(end, () => { from = null; });
    this.views.push({ canvas, closeness });
    return canvas;
  }

  constructor(private o: { renderer: THREE.WebGLRenderer; scene: THREE.Scene; group: () => THREE.Group | null; head: (out: THREE.Vector3) => THREE.Vector3 }) {
    const key = new THREE.DirectionalLight('#FFF4E8', 2.6), rim = new THREE.DirectionalLight('#CFE0FF', 2.4), fill = new THREE.HemisphereLight('#DDE4EE', '#2A2622', 0.9);
    key.position.set(1.6, 2.4, 2.4); rim.position.set(-2, 2.2, -2.4);
    this.lights.add(key, key.target, rim, rim.target, fill);
    this.lights.traverse((l) => l.layers.set(LAYER));
    this.camera.layers.set(LAYER);
  }

  start(): void { if (!this.frame) { this.o.scene.add(this.lights); this.frame = requestAnimationFrame(this.tick); } }
  stop(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.lights.removeFromParent();
    this.seen?.traverse((x) => x.layers.disable(LAYER));
    this.seen = null;
  }

  private tick = (now: number): void => {
    this.frame = requestAnimationFrame(this.tick);
    if (now - this.last < 32) return;
    this.last = now;
    for (const v of this.views) if (v.canvas.isConnected) try { this.draw(now, v); } catch { /* a body that is being swapped: next time */ }
  };

  private draw(now: number, { canvas, closeness: near }: View): void {
    const { renderer, scene } = this.o, group = this.o.group(), rect = canvas.getBoundingClientRect(), pen = canvas.getContext('2d')!;
    const ratio = renderer.getPixelRatio(), source = renderer.domElement;
    const fit = Math.min(1, source.width / (rect.width * ratio), source.height / (rect.height * ratio));
    const w = Math.floor(rect.width * fit), h = Math.floor(rect.height * fit), W = Math.floor(w * ratio), H = Math.floor(h * ratio);
    if (W < 8 || H < 8 || renderer.xr.isPresenting) return;
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    if (!group || !group.parent) { pen.clearRect(0, 0, W, H); return; }
    if (this.seen !== group) { this.seen?.traverse((x) => x.layers.disable(LAYER)); this.seen = group; this.measured = 0; this.size = ''; }
    if (now - this.measured > 700) {
      // Hair and clothes can arrive after the body does.
      group.traverse((x) => x.layers.enable(LAYER));
      // Going through every vertex gives the true height, and is only worth it when something changed.
      const size = `${group.scale.x.toFixed(3)} ${group.children.map((c) => c.scale.x.toFixed(5)).join()}`;
      if (size !== this.size) {
        this.size = size;
        let vertices = 0;
        group.traverse((x) => { vertices += (x as THREE.Mesh).geometry?.attributes?.position?.count ?? 0; });
        this.box.setFromObject(group, vertices < 400_000);
        this.height = THREE.MathUtils.clamp(this.box.max.y - group.position.y, 0.05, 40);
      }
      this.measured = now;
    }
    const head = this.o.head(new THREE.Vector3()), size = this.height;
    const yaw = group.rotation.y + this.turn;
    const centre = new THREE.Vector3(group.position.x, group.position.y + size * 0.5, group.position.z).lerp(new THREE.Vector3(head.x, head.y + size * 0.012, head.z), near);
    const tall = THREE.MathUtils.lerp(size * 1.16, size * 0.38, near), aspect = rect.width / rect.height;
    const far = Math.max(tall, (THREE.MathUtils.lerp(size * 0.62, size * 0.34, near)) / aspect) / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)));
    this.camera.aspect = aspect;
    this.camera.near = far * 0.05; this.camera.far = far * 6;
    this.camera.updateProjectionMatrix();
    this.camera.position.set(centre.x + Math.sin(yaw) * far, centre.y + size * 0.02, centre.z + Math.cos(yaw) * far);
    this.camera.lookAt(centre);
    this.camera.updateMatrixWorld(true);
    this.lights.position.copy(centre);
    this.lights.rotation.y = yaw;
    this.lights.scale.setScalar(size);
    this.lights.updateMatrixWorld(true);

    const kept = { background: scene.background, fog: scene.fog, shadows: renderer.shadowMap.autoUpdate, viewport: renderer.getViewport(new THREE.Vector4()), scissor: renderer.getScissor(new THREE.Vector4()), test: renderer.getScissorTest() };
    try {
      scene.background = this.background; scene.fog = null;
      renderer.shadowMap.autoUpdate = false;
      renderer.setViewport(0, 0, w, h); renderer.setScissor(0, 0, w, h); renderer.setScissorTest(true);
      renderer.render(scene, this.camera);
      pen.drawImage(source, 0, source.height - H, W, H, 0, 0, W, H);
    } finally {
      scene.background = kept.background; scene.fog = kept.fog;
      renderer.shadowMap.autoUpdate = kept.shadows;
      renderer.setViewport(kept.viewport); renderer.setScissor(kept.scissor); renderer.setScissorTest(kept.test);
    }
  }

  /** How tall the body stands, in metres. */
  get tall(): number { return this.seen ? this.height : 0; }
}
