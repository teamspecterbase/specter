// @ts-nocheck
import * as THREE from 'three';
import IDLE_POSE from './idle-pose.json';
import { BodyLimits, type Gaze } from './body-limits.js';

/**
 * Live body motion from the motion service (ARDY on a local GPU, a replay of
 * recorded clips, or the mock engine), relayed by the gateway at `/motion`.
 *
 * The service streams a source skeleton (ARDY's 77-joint SOMA skeleton, or the
 * 30-joint mock) as local joint rotations plus a root position, 30 times a
 * second. This driver plays those frames back with interpolation and retargets
 * them onto a Mixamo-style rig by bone direction: the source rests in a T-pose
 * and most character rigs rest in an A-pose, so rotations are transferred in
 * the body's space with a per-bone rest correction rather than copied.
 */

/** Source joint -> Mixamo bone name (matched without the "mixamorig" prefix). */
const RETARGET_MAP: Record<string, string> = {
  Hips: 'Hips', Spine1: 'Spine', Spine2: 'Spine1', Chest: 'Spine2',
  Neck1: 'Neck', Head: 'Head',
  LeftShoulder: 'LeftShoulder', LeftArm: 'LeftArm', LeftForeArm: 'LeftForeArm', LeftHand: 'LeftHand',
  RightShoulder: 'RightShoulder', RightArm: 'RightArm', RightForeArm: 'RightForeArm', RightHand: 'RightHand',
  LeftLeg: 'LeftUpLeg', LeftShin: 'LeftLeg', LeftFoot: 'LeftFoot', LeftToeBase: 'LeftToeBase',
  RightLeg: 'RightUpLeg', RightShin: 'RightLeg', RightFoot: 'RightFoot', RightToeBase: 'RightToeBase',
};
for (const side of ['Left', 'Right']) {
  for (let i = 1; i <= 3; i++) RETARGET_MAP[`${side}HandThumb${i}`] = `${side}HandThumb${i}`;
  for (const finger of ['Index', 'Middle', 'Ring', 'Pinky']) {
    // SOMA counts the metacarpal as 1; Mixamo starts at the proximal phalanx.
    for (let i = 2; i <= 4; i++) RETARGET_MAP[`${side}Hand${finger}${i}`] = `${side}Hand${finger}${i - 1}`;
  }
}

/** For aiming each mapped bone: the source joint its direction points at. */
const AIM_CHILD: Record<string, string> = {
  Hips: 'Spine1', Spine1: 'Spine2', Spine2: 'Chest', Chest: 'Neck1', Neck1: 'Head',
  LeftShoulder: 'LeftArm', LeftArm: 'LeftForeArm', LeftForeArm: 'LeftHand', LeftHand: 'LeftHandMiddle2',
  RightShoulder: 'RightArm', RightArm: 'RightForeArm', RightForeArm: 'RightHand', RightHand: 'RightHandMiddle2',
  LeftLeg: 'LeftShin', LeftShin: 'LeftFoot', LeftFoot: 'LeftToeBase',
  RightLeg: 'RightShin', RightShin: 'RightFoot', RightFoot: 'RightToeBase',
};
for (const side of ['Left', 'Right']) {
  AIM_CHILD[`${side}HandThumb1`] = `${side}HandThumb2`;
  AIM_CHILD[`${side}HandThumb2`] = `${side}HandThumb3`;
  for (const finger of ['Index', 'Middle', 'Ring', 'Pinky']) {
    AIM_CHILD[`${side}Hand${finger}2`] = `${side}Hand${finger}3`;
    AIM_CHILD[`${side}Hand${finger}3`] = `${side}Hand${finger}4`;
  }
}

/** Mixamo-normalized key: "mixamorig:LeftArm", "mixamorigLeftArm", "LeftArm" -> "leftarm". */
export function boneKey(name: string): string {
  const leaf = name.split(/[|]/).pop() ?? name;
  return leaf.replace(/^mixamorig\d*[:_]?/i, '').replace(/[^a-z0-9]/gi, '').toLowerCase();
}

/** Avatar state names -> prompts the motion model understands (single, upper-body actions work best). */
const STATE_PROMPTS: Record<string, string> = {
  idle: 'A person stands idle, shifting their weight.',
  talking: 'A person talks, gesturing naturally with their hands.',
  explaining: 'A person explains something, gesturing with both hands.',
  waving: 'A person waves with their right hand.',
  greeting: 'A person waves with their right hand.',
  pointing: 'A person points forward with their right hand.',
  thinking: 'A person looks around.',
  jump: 'A person jumps.',
  jumping: 'A person jumps.',
  nodding: 'A person nods their head.',
  no: 'A person shakes their head.',
  shrugging: 'A person shrugs.',
  cheering: 'A person raises both arms and cheers.',
  celebrating: 'A person raises both arms and cheers.',
  clapping: 'A person claps their hands.',
  dancing: 'A person dances.',
  handraising: 'A person raises their right hand.',
  coding: 'A person types on a keyboard.',
  texting: 'A person looks down at a phone in their hands.',
  crossarms: 'A person crosses their arms.',
  lean: 'A person leans forward.',
  walking: 'A person walks forward.',
  walkingforward: 'A person walks forward.',
  running: 'A person runs forward.',
  sitting: 'A person sits on a chair, relaxed.',
};

export function promptForState(state: string): string {
  const key = String(state || '').replace(/[^a-z]/gi, '').toLowerCase();
  if (STATE_PROMPTS[key]) return STATE_PROMPTS[key];
  const words = String(state || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase();
  return words ? `A person ${words}.` : STATE_PROMPTS.idle;
}

const UP = new THREE.Vector3(0, 1, 0);
/** How far the body may stray from the agent's spot before it is eased back. */
/** Hip joints ride about 9 cm above whatever is being sat on. */
const HIPS_OVER_SEAT = 0.09;

/** "take a step back" -> "A person takes a step back.", the form the motion model was trained on. */
export function promptForMotion(text: string): string {
  const words = String(text || '').trim().replace(/[.!\s]+$/, '');
  if (!words) return STATE_PROMPTS.idle;
  if (/^(a|an|the)\s+(person|man|woman|character|figure)\b/i.test(words)) return `${words}.`;
  const [first, ...rest] = words.split(/\s+/);
  let verb = first.toLowerCase();
  if (/ing$|[^s]s$/.test(verb)) { /* already usable */ }
  else if (/(ch|sh|ss|x|z|o)$/.test(verb)) verb += 'es';
  else if (/[^aeiou]y$/.test(verb)) verb = `${verb.slice(0, -1)}ies`;
  else verb += 's';
  return `A person ${/ing$/.test(verb) ? 'is ' : ''}${[verb, ...rest].join(' ').replace(/\b(your|my)\b/gi, 'their')}.`;
}

interface Frame { root: THREE.Vector3; rot: THREE.Quaternion[]; }

export type MotionStreamStatus = 'offline' | 'connecting' | 'connected' | 'streaming';

export class MotionStreamDriver {
  private ws: WebSocket | null = null;
  private retry = 0;
  private retryTimer: any = null;
  private disposed = false;

  // Source skeleton
  private joints: string[] = [];
  private parents: number[] = [];
  private restPos: THREE.Vector3[] = []; // global rest positions
  private srcHipHeight = 0;
  private fps = 30;
  private frames: Frame[] = [];
  private prev: Frame | null = null;
  private clock = 0;
  private playing = false;
  private srcGlobal: THREE.Quaternion[] = [];
  private srcLocal: THREE.Quaternion[] = [];
  private srcRoot = new THREE.Vector3();

  // Target
  private model: THREE.Object3D;
  private body: THREE.Object3D;
  private bones: THREE.Bone[] = [];
  /** The rig's own rest pose. Engines come and go while the body is moving, so it is recorded once. */
  private bind: Array<{ bone: THREE.Bone; position: THREE.Vector3; quaternion: THREE.Quaternion; scale: THREE.Vector3 }> = [];
  private map: Array<{ bone: THREE.Bone; src: number; post: THREE.Quaternion; parentStatic: THREE.Quaternion | null }> = [];
  private bodyQuat = new Map<THREE.Object3D, THREE.Quaternion>();
  private hips: THREE.Bone | null = null;
  private hipsSrc = -1;
  private hipsParentInv = new THREE.Matrix4();
  private tgtHipHeight = 0;
  private rootScale = 0;
  private anchor: THREE.Vector3 | null = null;
  private ready = false;

  status: MotionStreamStatus = 'offline';
  /** Frames received from the service (for a live fps readout). */
  framesReceived = 0;
  intent = '';
  showing = '';
  skeletonName = '';
  /** Which engine moves the body: 'ardy', 'builtin' or 'replay'. */
  engine = '';
  onStatus: ((status: MotionStreamStatus, driver: MotionStreamDriver) => void) | null = null;
  onShowing: ((label: string) => void) | null = null;
  /**
   * While set, travel and turning in the motion are handed over (body space, one step at a time)
   * to move the agent through the scene, instead of being held to its spot.
   */
  onTravel: ((x: number, z: number, turn: number) => void) | null = null;
  /** How fast the motion itself is covering ground, metres per second (measured while pinned). */
  travelSpeed = 0;
  /** How far the body may shift about its spot on its own (meters). */
  leash = 0.4;
  /** Hip height to settle to while sitting (above the agent's floor), or null when standing. */
  seatHeight: number | null = null;
  private seated = 0;
  /** Where the head should turn (body space). The rig is only ever steered here, never on top. */
  gaze: Gaze | null = null;
  private limits: BodyLimits | null = null;
  private leg = { thigh: 0.42, shin: 0.42, ankle: 0.09, below: 0.08 };
  /** What this body was last asked to do, whatever the service says it is doing. */
  private wanted = '';
  private wantedSince = 0;
  private held = false;
  private lastSeat = 0.45;
  /** Keep the body on its spot while it turns and shifts weight. */
  pinRoot = false;

  constructor(model: THREE.Object3D, body: THREE.Object3D, private options: { connect?: boolean; blendSeconds?: number } = {}) {
    this.model = model;
    this.body = body;
    model.traverse((o) => { if ((o as THREE.Bone).isBone) this.bones.push(o as THREE.Bone); });
    this.bind = this.bones.map((bone) => ({ bone, position: bone.position.clone(), quaternion: bone.quaternion.clone(), scale: bone.scale.clone() }));
    this.blendSeconds = options.blendSeconds ?? 0.5;
    this.standIdle();
    if (options.connect !== false) this.connect();
  }

  /** Until live motion arrives, stand the way ARDY idles rather than in the model file's own pose. */
  private standIdle() {
    this.setupSource({ skeleton: 'somaskel77', fps: 30, joints: IDLE_POSE.joints, parents: IDLE_POSE.parents, offsets: IDLE_POSE.offsets });
    if (this.ready) {
      const frame = { root: new THREE.Vector3(0, IDLE_POSE.root_height, 0), rot: IDLE_POSE.rotations.map((q) => new THREE.Quaternion(q[0], q[1], q[2], q[3])) };
      this.poseSource(frame, frame, 0);
      this.retarget();
    }
    this.ready = false;
    this.blendFrom = null;
    this.skeletonName = '';
  }

  /** Feed one message from the motion service (used by the socket, and by tests). */
  receive(msg: any) {
    this.handle(typeof msg === 'string' ? msg : JSON.stringify(msg));
  }

  /** Called now and then: puts right what got lost on the way. */
  check() { if (document.visibilityState === 'visible' && document.hasFocus()) this.insist(); }

  get active(): boolean { return this.ready && this.playing; }
  get mappedBones(): number { return this.map.length; }

  private setStatus(status: MotionStreamStatus) {
    if (this.status === status) return;
    this.status = status;
    this.onStatus?.(status, this);
  }

  private connect() {
    if (this.disposed) return;
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const access = new URLSearchParams(location.search).get('access');
    const url = `${protocol}//${location.host}/motion${access ? `?access=${encodeURIComponent(access)}` : ''}`;
    this.setStatus('connecting');
    let ws: WebSocket;
    try { ws = new WebSocket(url); } catch { this.scheduleRetry(); return; }
    this.ws = ws;
    ws.onmessage = (ev) => this.handle(ev.data);
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.ready = false;
      this.playing = false;
      this.frames = [];
      this.setStatus('offline');
      this.scheduleRetry();
    };
    ws.onerror = () => { /* close follows */ };
  }

  private scheduleRetry() {
    if (this.disposed || this.retryTimer) return;
    const delay = Math.min(1000 * 2 ** this.retry++, 10000);
    this.retryTimer = setTimeout(() => { this.retryTimer = null; this.connect(); }, delay);
  }

  private handle(raw: string) {
    let msg: any;
    try { msg = JSON.parse(raw); } catch { return; }
    switch (msg.type) {
      case 'hello':
        this.retry = 0;
        this.setupSource(msg);
        if (msg.intent?.prompt) this.intent = msg.intent.prompt;
        // A new connection or engine starts from its own idea of what to do. Tell it ours.
        this.insist(true);
        this.setStatus('connected');
        break;
      case 'frame':
        if (!this.ready || !Array.isArray(msg.rot)) return;
        this.framesReceived++;
        this.frames.push({
          root: new THREE.Vector3(msg.root[0], msg.root[1], msg.root[2]),
          rot: msg.rot.map((q: number[]) => new THREE.Quaternion(q[0], q[1], q[2], q[3])),
        });
        if (this.frames.length > this.fps * 0.5) {
          // Playback fell behind (a busy or hidden page): skip ahead, but ease across the gap.
          this.frames.splice(0, this.frames.length - Math.round(this.fps * 0.25));
          if (this.playing) this.easeFromHere(0.3);
        }
        break;
      case 'intent':
        this.intent = String(msg.prompt ?? '');
        break;
      case 'showing':
        this.showing = String(msg.label ?? '');
        this.onShowing?.(this.showing);
        break;
      case 'motion_status':
        if (msg.status === 'offline') { this.ready = false; this.playing = false; this.setStatus('offline'); }
        break;
    }
  }

  private setupSource(hello: any) {
    this.joints = hello.joints;
    this.parents = hello.parents;
    this.fps = Number(hello.fps) || 30;
    this.skeletonName = String(hello.skeleton ?? '');
    this.engine = String(hello.engine ?? '');
    this.showing = '';
    const n = this.joints.length;
    this.restPos = new Array(n);
    for (let i = 0; i < n; i++) {
      const o = hello.offsets[i];
      const p = this.parents[i];
      const local = p < 0 ? new THREE.Vector3() : new THREE.Vector3(o[0], o[1], o[2]);
      this.restPos[i] = p < 0 ? local : local.add(this.restPos[p]);
      if (p < 0) this.srcHipHeight = Number(o[1]) || 0;
    }
    this.srcGlobal = Array.from({ length: n }, () => new THREE.Quaternion());
    this.srcLocal = Array.from({ length: n }, () => new THREE.Quaternion());
    this.frames = [];
    this.prev = null;
    this.playing = false;
    this.rootScale = 0;
    this.anchor = null;
    this.yawAnchor = 0;
    this.limits = new BodyLimits(this.joints, this.parents);
    this.buildRetarget();
    this.easeFromHere(this.options.blendSeconds ?? 0.5);
    this.ready = this.map.length > 0;
  }

  /** Blend from the pose on screen into whatever comes next. */
  private easeFromHere(seconds: number) {
    this.blendFrom = this.bones.map((bone) => ({ bone, position: bone.position.clone(), quaternion: bone.quaternion.clone() }));
    this.blendTime = 0;
    this.blendSeconds = seconds;
  }

  /**
   * Playback was away (tab hidden, computer asleep, world paused) while the service kept going.
   * Take the motion as it is now for the agent's own spot and heading, and ease into it.
   */
  resume() {
    if (this.frames.length > 4) this.frames.splice(0, this.frames.length - 4);
    if (this.playing && this.frames.length) this.prev = this.frames.shift()!;
    this.clock = 0;
    this.anchor = null;
    this.yawFresh = true;
    this.easeFromHere(0.6);
    this.insist(true);
  }

  /** Make sure the service is doing what this body was asked: a lost message must not leave it standing on a chair. */
  private insist(now = false) {
    if (!this.wanted || this.intent === this.wanted || this.ws?.readyState !== WebSocket.OPEN) return;
    if (!now && performance.now() - this.wantedSince < 3000) return;
    this.wantedSince = performance.now();
    this.ws.send(JSON.stringify({ type: 'intent', prompt: this.wanted }));
  }

  private buildRetarget() {
    this.map = [];
    const byKey = new Map<string, THREE.Bone>();
    for (const b of this.bones) byKey.set(boneKey(b.name), b);
    const srcIndex = new Map(this.joints.map((j, i) => [j, i]));

    // Bind pose, measured in the body's (avatar group's) space. The body may be mid-motion
    // from the previous engine: put it at rest to measure, then back so nothing flickers.
    const posed = this.bones.map((bone) => ({ bone, position: bone.position.clone(), quaternion: bone.quaternion.clone(), scale: bone.scale.clone() }));
    const pose = (from: typeof posed) => {
      for (const { bone, position, quaternion, scale } of from) {
        bone.position.copy(position); bone.quaternion.copy(quaternion); bone.scale.copy(scale);
      }
      this.body.updateWorldMatrix(true, true);
    };
    pose(this.bind);
    const bodyInv = new THREE.Matrix4().copy(this.body.matrixWorld).invert();
    const restMatrix = new Map<THREE.Object3D, THREE.Matrix4>();
    const restOf = (o: THREE.Object3D) => {
      let m = restMatrix.get(o);
      if (!m) { m = new THREE.Matrix4().multiplyMatrices(bodyInv, o.matrixWorld); restMatrix.set(o, m); }
      return m;
    };
    const rotOf = (m: THREE.Matrix4) => {
      const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
      m.decompose(p, q, s);
      return q;
    };
    const posOf = (m: THREE.Matrix4) => new THREE.Vector3().setFromMatrixPosition(m);

    for (const [src, tgtName] of Object.entries(RETARGET_MAP)) {
      const s = srcIndex.get(src);
      const bone = byKey.get(tgtName.toLowerCase());
      if (s == null || !bone) continue;
      const tRest = restOf(bone);
      const t0 = rotOf(tRest);
      let corr = new THREE.Quaternion();
      const aim = AIM_CHILD[src];
      if (aim) {
        const sc = srcIndex.get(aim);
        const tcName = RETARGET_MAP[aim];
        const tc = tcName ? byKey.get(tcName.toLowerCase()) : undefined;
        if (sc != null && tc) {
          const dS = this.restPos[sc].clone().sub(this.restPos[s]);
          const dT = posOf(restOf(tc)).sub(posOf(tRest));
          if (dS.lengthSq() > 1e-10 && dT.lengthSq() > 1e-10) corr.setFromUnitVectors(dT.normalize(), dS.normalize());
        }
      }
      // Source rest rotations are identity, so target(t) = source(t) * corr * targetRest.
      this.map.push({ bone, src: s, post: corr.multiply(t0), parentStatic: null });
    }
    // Parents first, so body-space parent rotations are ready when a child is solved.
    const depth = (o: THREE.Object3D) => { let d = 0; for (let p = o.parent; p; p = p.parent) d++; return d; };
    this.map.sort((a, b) => depth(a.bone) - depth(b.bone));
    const mapped = new Set(this.map.map((m) => m.bone));
    for (const entry of this.map) {
      // Nearest mapped ancestor is solved this frame; anything above it is treated as static.
      let p = entry.bone.parent;
      while (p && !mapped.has(p as THREE.Bone) && p !== this.body) p = p.parent;
      if (!p || p === this.body) entry.parentStatic = entry.bone.parent ? rotOf(restOf(entry.bone.parent)) : new THREE.Quaternion();
      else if (p !== entry.bone.parent) {
        // Unmapped bones in between keep their bind pose relative to the mapped ancestor.
        const between = new THREE.Matrix4().copy(restOf(p)).invert().multiply(restOf(entry.bone.parent!));
        (entry as any).between = rotOf(between);
        (entry as any).ancestor = p;
      }
    }
    const hips = this.map.find((m) => this.joints[m.src] === 'Hips');
    this.hips = hips?.bone ?? null;
    this.hipsSrc = hips?.src ?? -1;
    if (this.hips?.parent) {
      this.hipsParentInv.copy(restOf(this.hips.parent)).invert();
      this.tgtHipHeight = posOf(restOf(this.hips)).y;
    }
    const [hip, knee, ankle] = ['leftupleg', 'leftleg', 'leftfoot'].map((k) => byKey.get(k));
    if (hip && knee && ankle) {
      const [h, k, a] = [hip, knee, ankle].map((b) => posOf(restOf(b)));
      this.leg = { thigh: h.distanceTo(k), shin: k.distanceTo(a), ankle: Math.max(0.02, a.y), below: this.tgtHipHeight ? Math.max(0, this.tgtHipHeight - h.y) : 0 };
    }
    pose(posed);
  }

  /** Ask the body for a new behavior (a short natural-language prompt). */
  sendIntent(prompt: string, holdSeconds = 0): boolean {
    const text = String(prompt || '').trim().slice(0, 300);
    if (!text) return false;
    if (text !== this.wanted) { this.wanted = text; this.wantedSince = performance.now(); }
    if (text === this.intent) return false;
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify({ type: 'intent', prompt: text, ...(holdSeconds ? { hold: holdSeconds } : {}) }));
    this.intent = text;
    return true;
  }

  /** Advance playback and pose the rig. Call after any animation mixer update. */
  update(dt: number): boolean {
    if (!this.ready) return false;
    if (!(dt > 0)) { this.held = true; return this.playing; } // paused: hold the pose
    if (this.held) { this.held = false; this.resume(); }
    if (!this.playing) {
      if (this.frames.length < 3) return false;
      this.playing = true;
      this.prev = this.frames.shift()!;
      this.clock = 0;
      this.setStatus('streaming');
    }
    this.clock += dt * this.fps;
    while (this.clock >= 1 && this.frames.length) {
      this.prev = this.frames.shift()!;
      this.clock -= 1;
    }
    if (!this.frames.length) this.clock = Math.min(this.clock, 1);
    const a = this.prev!;
    const b = this.frames[0] ?? a;
    this.poseSource(a, b, Math.min(this.clock, 1));
    this.keepHeading(dt);
    this.settleSeat(dt);
    this.limits?.apply(this.srcGlobal, this.srcLocal, this.seated, this.seated > 0.001 ? { ...this.leg, hip: this.lastSeat + HIPS_OVER_SEAT - this.leg.below } : null, this.gaze);
    this.retarget();
    this.blendIn(dt);
    return true;
  }

  /** Ease out of whatever pose the previous engine left, so a switch does not pop. */
  private blendIn(dt: number) {
    if (!this.blendFrom) return;
    this.blendTime += dt;
    const t = this.blendTime / this.blendSeconds;
    if (!(t < 1)) { this.blendFrom = null; return; }
    const keep = 1 - t * t * (3 - 2 * t);
    for (const { bone, position, quaternion } of this.blendFrom) {
      bone.quaternion.slerp(quaternion, keep);
      if (bone === this.hips) bone.position.lerp(position, keep);
    }
  }

  private blendSeconds = 0.5;
  private blendTime = 0;
  private blendFrom: Array<{ bone: THREE.Bone; position: THREE.Vector3; quaternion: THREE.Quaternion }> | null = null;

  private poseSource(a: Frame, b: Frame, t: number) {
    // Source forward kinematics (rest rotations are identity).
    const n = this.joints.length;
    for (let i = 0; i < n; i++) {
      const q = this.srcLocal[i].copy(a.rot[i]).slerp(b.rot[i], t);
      const p = this.parents[i];
      if (p < 0) this.srcGlobal[i].copy(q);
      else this.srcGlobal[i].multiplyQuaternions(this.srcGlobal[p], q);
    }
    this.srcRoot.copy(a.root).lerp(b.root, t);
  }

  /**
   * The motion model turns and wanders in a space of its own, while the scene decides where the
   * agent stands and faces. Small turns pass through; larger ones are eased back, quickly while
   * walking a path, so the body never ends up facing or standing somewhere else.
   */
  private keepHeading(dt: number) {
    const hips = Math.max(0, this.joints.indexOf('Hips'));
    const forward = this.tmpV.set(0, 0, 1).applyQuaternion(this.srcGlobal[hips]);
    if (Math.hypot(forward.x, forward.z) > 0.2) {
      if (this.yawFresh) { this.yawAnchor = Math.atan2(forward.x, forward.z); this.yawFresh = false; }
      const turn = Math.atan2(forward.x, forward.z) - this.yawAnchor;
      const relative = Math.atan2(Math.sin(turn), Math.cos(turn));
      if (this.onTravel) { this.travelTurn = relative; this.yawAnchor += relative; }
      const slack = this.pinRoot ? 0.1 : 0.9;
      const excess = Math.sign(relative) * Math.max(0, Math.abs(relative) - slack);
      if (!this.onTravel) this.yawAnchor += excess * (1 - Math.exp(-dt * (this.pinRoot ? 6 : 0.8)));
    }
    this.headingFix.setFromAxisAngle(UP, -this.yawAnchor);
    for (const q of this.srcGlobal) q.premultiply(this.headingFix);
    this.stepSeconds = dt;
  }

  private settleSeat(dt: number) {
    this.seated += ((this.seatHeight == null ? 0 : 1) - this.seated) * (1 - Math.exp(-dt * 5));
    if (this.seatHeight != null) this.lastSeat = this.seatHeight;
  }

  private yawFresh = false;
  private travelTurn = 0;
  private yawAnchor = 0;
  private headingFix = new THREE.Quaternion();
  private stepSeconds = 0;
  private tmpQ = new THREE.Quaternion();
  private tmpV = new THREE.Vector3();

  private retarget() {
    this.bodyQuat.clear();
    for (const entry of this.map) {
      const want = this.tmpQ.multiplyQuaternions(this.srcGlobal[entry.src], entry.post);
      let parentQ: THREE.Quaternion;
      if (entry.parentStatic) parentQ = entry.parentStatic;
      else if ((entry as any).ancestor) {
        parentQ = (this.bodyQuat.get((entry as any).ancestor) ?? new THREE.Quaternion()).clone().multiply((entry as any).between);
      }
      else parentQ = this.bodyQuat.get(entry.bone.parent!) ?? new THREE.Quaternion();
      const local = parentQ.clone().invert().multiply(want).normalize();
      entry.bone.quaternion.copy(local);
      this.bodyQuat.set(entry.bone, want.clone());
    }
    if (this.hips && this.hipsSrc >= 0) {
      if (!this.rootScale) {
        // ARDY's skeleton rests with the root at the origin, so its standing height is known
        // separately. (Its first frame will not do: the body may be crouching or mid-jump.)
        const h = this.srcHipHeight > 0.1 ? this.srcHipHeight : /^somaskel/.test(this.skeletonName) ? IDLE_POSE.standing_height : this.srcRoot.y;
        this.rootScale = h > 0.1 && this.tgtHipHeight > 0.01 ? this.tgtHipHeight / h : 1;
      }
      const pos = this.tmpV.copy(this.srcRoot).multiplyScalar(this.rootScale);
      if (!this.anchor) this.anchor = new THREE.Vector3(pos.x, 0, pos.z);
      // Pinned (walking a path): the scene moves the agent, so the model's own travel is forgotten.
      if (this.pinRoot) {
        if (this.stepSeconds > 0) {
          const speed = Math.hypot(pos.x - this.anchor.x, pos.z - this.anchor.z) / this.stepSeconds;
          // Frames skipped or blended over look like a leap. Legs do not go that fast.
          if (speed < 8) this.travelSpeed += (speed - this.travelSpeed) * (1 - Math.exp(-this.stepSeconds * 12));
        }
        this.anchor.set(pos.x, 0, pos.z);
      } else this.travelSpeed = 0;
      pos.sub(this.anchor);
      if (this.onTravel) {
        this.anchor.x += pos.x;
        this.anchor.z += pos.z;
        const step = new THREE.Vector3(pos.x, 0, pos.z).applyQuaternion(this.headingFix);
        pos.x = 0; pos.z = 0;
        this.onTravel(step.x, step.z, this.travelTurn);
        this.travelTurn = 0;
      }
      const strayed = Math.hypot(pos.x, pos.z);
      if (strayed > this.leash) {
        const pull = (1 - this.leash / strayed) * (1 - Math.exp(-this.stepSeconds * 2));
        this.anchor.x += pos.x * pull;
        this.anchor.z += pos.z * pull;
      }
      pos.applyQuaternion(this.headingFix);
      if (this.seated > 0.01) pos.y += (this.lastSeat + HIPS_OVER_SEAT - pos.y) * this.seated;
      pos.applyMatrix4(this.hipsParentInv);
      this.hips.position.copy(pos);
    }
  }

  dispose() {
    this.disposed = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    try { this.ws?.close(); } catch { /* ignore */ }
    this.ws = null;
  }
}
