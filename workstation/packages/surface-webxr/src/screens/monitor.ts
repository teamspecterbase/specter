import * as THREE from 'three';
import { createRoundedPlane } from '../panel-geometry.js';
import { OVERLAY_LAYER } from '../agent-sight.js';
import { centreHeight, type Place } from './places.js';

/** A monitor in the scene, and whatever is on it: live pictures, text drawn here, or a video. */

export const WIDE = 1280, HIGH = 720;
const BEZEL = 0.012, DEEP = 0.022;

export interface Doc { name: string; text: string; status: string; lang: string; changed: number[]; at: number; cut?: boolean; }

const FRAME = new THREE.MeshStandardMaterial({ color: 0x17181b, roughness: 0.55, metalness: 0.35 });
const STAND = new THREE.MeshStandardMaterial({ color: 0x24262a, roughness: 0.4, metalness: 0.7 });

export class Monitor {
  readonly group = new THREE.Group();
  readonly face: THREE.Mesh<THREE.ShapeGeometry, THREE.MeshBasicMaterial>;
  readonly textLines = { first: 0, pinned: true };
  place: Place | null = null;
  aspect = HIGH / WIDE;
  private body = new THREE.Group();
  private outline: THREE.LineLoop;
  private pictures: THREE.Texture | null = null;
  private drawn: { canvas: HTMLCanvasElement; texture: THREE.CanvasTexture } | null = null;
  private doc: Doc | null = null;
  private next: Blob | null = null;
  private decoding = false;
  private gone = false;

  constructor(readonly id: string, private sharp: number) {
    this.face = new THREE.Mesh(new THREE.ShapeGeometry(), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false, fog: false }));
    this.outline = new THREE.LineLoop(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, toneMapped: false }));
    this.outline.layers.set(OVERLAY_LAYER);
    this.outline.visible = false;
    this.group.add(this.body, this.face, this.outline);
    this.group.visible = false;
    this.group.name = id;
  }

  set highlighted(on: boolean) { this.outline.visible = on; }

  /** Drawn over whatever stands against it, like the glasses on a table. */
  set inFront(on: boolean) {
    const m = this.face.material;
    if (m.depthTest === !on) return;
    m.depthTest = !on;
    m.transparent = on;
    m.needsUpdate = true;
    this.face.renderOrder = on ? 50 : 0;
  }

  get size(): { width: number; height: number } { const width = this.place?.width ?? 1; return { width, height: width * this.aspect }; }

  /** The middle of the picture, and which way it faces. */
  centre(out = new THREE.Vector3()): THREE.Vector3 { return this.face.getWorldPosition(out); }
  normal(out = new THREE.Vector3()): THREE.Vector3 { return out.set(0, 0, 1).applyQuaternion(this.group.quaternion); }

  put(place: Place): void {
    const rebuild = !this.place || this.place.width !== place.width || this.place.desk !== place.desk || this.place.mount !== place.mount || this.place.height !== place.height || !this.body.children.length;
    this.place = place;
    this.group.position.set(...place.position);
    this.group.rotation.set(-(place.tilt ?? 0), place.yaw, 0, 'YXZ');
    this.group.visible = true;
    if (rebuild) this.build();
    this.group.updateMatrixWorld(true);
  }

  private build(): void {
    const { width: w, height: h } = this.size, y = centreHeight(this.place!, this.aspect);
    for (const m of [...this.body.children] as THREE.Mesh[]) { m.geometry.dispose(); this.body.remove(m); }
    const add = (geometry: THREE.BufferGeometry, material: THREE.Material, x: number, py: number, z: number) => {
      const m = new THREE.Mesh(geometry, material);
      m.position.set(x, py, z);
      m.castShadow = m.receiveShadow = true;
      this.body.add(m);
    };
    // On a laptop or tablet only a thin plate, as high as its glass; elsewhere a frame.
    const glass = this.place!.mount ? this.place!.height ?? 0 : 0, deep = glass ? 0.002 : DEEP;
    const r = glass ? 0.004 : 0.018, shape = new THREE.Shape(), hw = w / 2 + (glass ? 0 : BEZEL), hh = glass ? Math.max(glass, h) / 2 : h / 2 + BEZEL;
    shape.moveTo(-hw + r, -hh).lineTo(hw - r, -hh).quadraticCurveTo(hw, -hh, hw, -hh + r).lineTo(hw, hh - r).quadraticCurveTo(hw, hh, hw - r, hh)
      .lineTo(-hw + r, hh).quadraticCurveTo(-hw, hh, -hw, hh - r).lineTo(-hw, -hh + r).quadraticCurveTo(-hw, -hh, -hw + r, -hh);
    add(new THREE.ExtrudeGeometry(shape, { depth: deep, bevelEnabled: false }), FRAME, 0, y, -deep - 0.001);
    // On a monitor of the scene's own there is already a stand.
    if (!this.place!.mount) {
      const small = Boolean(this.place!.desk), pole = small ? 0.009 : 0.016, back = -DEEP - pole - 0.004;
      add(new THREE.CylinderGeometry(pole, pole, y, 16), STAND, 0, y / 2, back);
      add(new THREE.BoxGeometry(w * 0.16, h * 0.18, 0.02), STAND, 0, y, back + 0.006);
      const foot = small ? 0.1 : 0.21;
      add(new THREE.CylinderGeometry(foot, foot * 1.03, small ? 0.008 : 0.014, 40), STAND, 0, small ? 0.004 : 0.007, back);
    }
    this.face.geometry.dispose();
    this.face.geometry = createRoundedPlane(w, h, glass ? 0.002 : 0.008);
    this.face.position.set(0, y, 0.0005);
    const line = new THREE.Path().moveTo(-hw - 0.006, -hh - 0.006).lineTo(hw + 0.006, -hh - 0.006).lineTo(hw + 0.006, hh + 0.006).lineTo(-hw - 0.006, hh + 0.006);
    this.outline.geometry.dispose();
    this.outline.geometry = new THREE.BufferGeometry().setFromPoints(line.getPoints());
    this.outline.position.set(0, y, 0.002);
  }

  private wear(texture: THREE.Texture): void {
    if (this.face.material.map === texture) return;
    const first = !this.face.material.map;
    this.face.material.map = texture;
    if (first) this.face.material.needsUpdate = true;
  }

  private prepare<T extends THREE.Texture>(t: T): T {
    t.colorSpace = THREE.SRGBColorSpace;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.anisotropy = this.sharp;
    return t;
  }

  /** A new picture of the page. When they come faster than they can be unpacked, only the newest counts. */
  picture(jpeg: Blob): Promise<void> {
    this.next = jpeg;
    return this.decoding ? Promise.resolve() : this.unpack();
  }

  private async unpack(): Promise<void> {
    this.decoding = true;
    while (this.next && !this.gone) {
      const jpeg = this.next;
      this.next = null;
      try {
        const bitmap = await createImageBitmap(jpeg, { imageOrientation: 'flipY' });
        if (this.gone) { bitmap.close(); break; }
        const old = this.pictures?.image as ImageBitmap | undefined;
        if (!this.pictures || old?.width !== bitmap.width || old?.height !== bitmap.height) {
          this.pictures?.dispose();
          this.pictures = this.prepare(new THREE.Texture());
          this.pictures.flipY = false;
        }
        this.pictures.image = bitmap;
        this.pictures.needsUpdate = true;
        this.wear(this.pictures);
        // The last one is on the graphics card by now or never will be.
        if (old) setTimeout(() => old.close(), 1000);
      } catch { /* a broken picture: the next one will do */ }
    }
    this.decoding = false;
  }

  get hasPicture(): boolean { return this.pictures != null; }

  /** One of the user's own windows, as a video. */
  video(video: HTMLVideoElement): void {
    this.aspect = (video.videoHeight || HIGH) / (video.videoWidth || WIDE);
    const t = new THREE.VideoTexture(video);
    t.colorSpace = THREE.SRGBColorSpace;
    this.wear(t);
    if (this.place) this.build();
  }

  private canvas(): CanvasRenderingContext2D {
    if (!this.drawn) {
      const canvas = document.createElement('canvas');
      canvas.width = WIDE;
      canvas.height = HIGH;
      this.drawn = { canvas, texture: this.prepare(new THREE.CanvasTexture(canvas)) };
    }
    this.drawn.texture.needsUpdate = true;
    this.wear(this.drawn.texture);
    return this.drawn.canvas.getContext('2d')!;
  }

  message(title: string, text = ''): void {
    const c = this.canvas();
    c.fillStyle = '#0c0d0f';
    c.fillRect(0, 0, WIDE, HIGH);
    c.textAlign = 'center';
    c.fillStyle = '#e8e9eb';
    c.font = '600 34px Inter, system-ui, sans-serif';
    c.fillText(title, WIDE / 2, HIGH / 2 - (text ? 14 : -10), WIDE - 160);
    c.fillStyle = '#8b8f98';
    c.font = '22px Inter, system-ui, sans-serif';
    wrap(c, text, WIDE - 320).slice(0, 4).forEach((line, i) => c.fillText(line, WIDE / 2, HIGH / 2 + 30 + i * 32));
    c.textAlign = 'left';
  }

  show(doc: Doc): void {
    const same = this.doc?.name === doc.name;
    this.doc = doc;
    const lines = doc.text.split('\n').length;
    if (doc.lang === 'terminal') { if (!same || this.textLines.pinned) this.textLines.first = Math.max(0, lines - ROWS); }
    // Go to what just changed, a few lines from the top. Someone reading further down is left alone.
    else if (doc.changed.length && this.textLines.pinned) this.textLines.first = Math.max(0, Math.min(doc.changed[0] - 6, lines - ROWS));
    else if (!same) { this.textLines.first = 0; this.textLines.pinned = true; }
    this.textLines.first = Math.max(0, Math.min(this.textLines.first, Math.max(0, lines - ROWS)));
    this.drawText();
  }

  scroll(by: number): void {
    if (!this.doc) return;
    const last = Math.max(0, this.doc.text.split('\n').length - ROWS);
    this.textLines.first = Math.max(0, Math.min(last, Math.round(this.textLines.first + by)));
    this.textLines.pinned = this.doc.lang === 'terminal' ? this.textLines.first >= last : false;
    this.drawText();
  }

  private drawText(): void {
    const doc = this.doc;
    if (!doc) return;
    if (doc.status === 'idle') { this.message('Nothing in progress', 'Files being written and commands being run show up here.'); return; }
    const c = this.canvas(), terminal = doc.lang === 'terminal', lines = doc.text.split('\n'), { first } = this.textLines;
    c.fillStyle = '#0c0d0f';
    c.fillRect(0, 0, WIDE, HIGH);
    c.fillStyle = '#15171a';
    c.fillRect(0, 0, WIDE, BAR);
    c.textBaseline = 'middle';
    c.font = '600 21px Inter, system-ui, sans-serif';
    c.fillStyle = '#e8e9eb';
    const busy = doc.status === 'writing' || doc.status === 'running', bad = /fail|not saved/.test(doc.status);
    c.fillText(cut(c, doc.name, WIDE - 260), 24, BAR / 2 + 1);
    c.textAlign = 'right';
    c.font = '19px Inter, system-ui, sans-serif';
    c.fillStyle = bad ? '#ff8b7e' : busy ? '#ffffff' : '#8b8f98';
    c.fillText(doc.status ? doc.status[0].toUpperCase() + doc.status.slice(1) : '', WIDE - 24, BAR / 2 + 1);
    if (busy) { c.beginPath(); c.arc(WIDE - 38 - c.measureText(doc.status).width, BAR / 2, 5, 0, 7); c.fill(); }
    c.textAlign = 'left';
    c.font = '19px "JetBrains Mono Variable", "JetBrains Mono", ui-monospace, Consolas, monospace';
    const cell = c.measureText('0').width, gutter = terminal ? 24 : 34 + String(lines.length).length * cell, changed = new Set(doc.changed);
    let block = false;
    if (!terminal) for (const line of lines.slice(0, first)) block = blockAfter(line, block);
    for (let i = first; i < Math.min(lines.length, first + ROWS); i++) {
      const y = BAR + 20 + (i - first) * ROW;
      if (changed.has(i)) { c.fillStyle = 'rgba(255,255,255,.075)'; c.fillRect(0, y - ROW / 2, WIDE, ROW); c.fillStyle = '#fff'; c.fillRect(0, y - ROW / 2, 4, ROW); }
      if (!terminal) { c.fillStyle = changed.has(i) ? '#c9ccd2' : '#4c505a'; c.textAlign = 'right'; c.fillText(String(i + 1), gutter - 18, y); c.textAlign = 'left'; }
      const line = lines[i].replace(/\t/g, '  ').slice(0, 220);
      if (terminal) { c.fillStyle = i === 0 && line.startsWith('$') ? '#ffffff' : '#c3c6cc'; c.fillText(line, gutter, y); continue; }
      let x = gutter;
      for (const [text, color] of colors(line, doc.lang, block)) { c.fillStyle = color; c.fillText(text, x, y); x += text.length * cell; }
      block = blockAfter(line, block);
    }
    if (lines.length > ROWS) {
      const track = HIGH - BAR - 8, size = Math.max(30, (track * ROWS) / lines.length);
      c.fillStyle = 'rgba(255,255,255,.22)';
      c.fillRect(WIDE - 8, BAR + 4 + ((track - size) * first) / (lines.length - ROWS), 4, size);
    }
    c.textBaseline = 'alphabetic';
  }

  dispose(): void {
    this.gone = true;
    this.group.removeFromParent();
    for (const m of this.body.children as THREE.Mesh[]) m.geometry.dispose();
    this.face.geometry.dispose();
    this.face.material.map?.dispose();
    this.face.material.dispose();
    this.pictures?.dispose();
    this.drawn?.texture.dispose();
    this.outline.geometry.dispose();
  }
}

const BAR = 46, ROW = 25;
export const ROWS = Math.floor((HIGH - BAR - 14) / ROW);

function cut(c: CanvasRenderingContext2D, text: string, width: number): string {
  if (c.measureText(text).width <= width) return text;
  while (text && c.measureText(`${text}…`).width > width) text = text.slice(0, -1);
  return `${text}…`;
}

function wrap(c: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    if (line && c.measureText(`${line} ${word}`).width > width) { lines.push(line); line = word; }
    else line = line ? `${line} ${word}` : word;
  }
  return line ? [...lines, line] : lines;
}

const WORDS = /^(?:const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|new|class|extends|import|export|from|default|async|await|try|catch|finally|throw|typeof|instanceof|in|of|this|null|undefined|true|false|def|elif|except|with|as|pass|raise|lambda|not|and|or|is|None|True|False|self|yield|public|private|static|void|int|float|double|bool|string|struct|enum|interface|type|fn|mut|pub|use|match|package|func|go)$/;

/** Enough coloring to read code from across a room; this is not a compiler. */
export function colors(line: string, lang: string, block: boolean): Array<[string, string]> {
  const plain = '#d6d8dd', quiet = '#6d727d';
  if (/^(md|txt|log|csv|)$/.test(lang)) return [[line, /^#{1,6} /.test(line) ? '#ffffff' : plain]];
  if (block) return [[line, quiet]];
  const hash = /^(py|sh|yaml|yml|toml|rb|ps1)$/.test(lang), out: Array<[string, string]> = [];
  const parts = /(\/\/.*$|#.*$|\/\*.*?(?:\*\/|$)|<!--.*?(?:-->|$))|("(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|`(?:\\.|[^`\\])*`?)|(\b\d[\w.]*\b)|([A-Za-z_$][\w$]*)|(\s+|.)/g;
  for (const m of line.matchAll(parts)) {
    const [text, comment, quoted, number, word] = m;
    if (comment && (comment[0] === '#' ? hash : !hash || comment[0] === '<')) out.push([text, quiet]);
    else if (comment) out.push([text, plain]);
    else if (quoted) out.push([text, '#a8d3a0']);
    else if (number) out.push([text, '#e3b98a']);
    else if (word) out.push([text, WORDS.test(word) ? '#9db8e8' : plain]);
    else out.push([text, '#a4a8b1']);
  }
  return out;
}

function blockAfter(line: string, block: boolean): boolean {
  const open = line.lastIndexOf('/*'), close = line.lastIndexOf('*/');
  return open === close ? block : open > close;
}
