// @ts-nocheck
import { typed } from './pair-dialog.js';
import { createPanels } from './panels.js';
import { MARK } from './mark.js';
import * as THREE from 'three';
import { initVoicePicker } from './voice-picker.js';
import type { WorkspaceEnvironment } from './workspace-environment.js';

/**
 * The workstation shell around the 3D viewport: menus, outliner, inspector,
 * bottom dock (console, output, memory, agents, store, activity timeline),
 * status bar and the Desktop / VR / Passthrough switch.
 *
 * The scene, agent, conversation and XR logic live in main.ts and the shared
 * managers; this module reads their state and drives them through the same
 * public calls and DOM controls the rest of the surface uses.
 */

export interface WorkstationDeps {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  controls: any;
  avatar: any;
  ui: any;
  connection: any;
  sceneObjects: any;
  terminalViewer: any;
  browserViewer: any;
  appPanels: any;
  screens: () => any;
  workspaceEnv: WorkspaceEnvironment;
  isAgentSpawned: () => boolean;
  onAvatarMoved: () => void;
  /** The agent's senses and the play area (made after this shell, so looked up when used). */
  living: () => any;
  /** Undo and redo for edits to the scene. */
  live: () => any;
}

type DockTab = 'console' | 'output' | 'memory' | 'agents' | 'store';
type XRMode = 'vr' | 'passthrough';

/** Tool shortcuts. Never use a movement key (W, A, S, D, Shift) here. */
export const TOOL_KEYS: Record<string, 'select' | 'move' | 'rotate'> = { Digit1: 'select', Digit2: 'move', Digit3: 'rotate' };

const $ = (id: string) => document.getElementById(id);
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n: number, d = 2) => (Number.isFinite(n) ? n.toFixed(d) : '—');

const ICONS = {
  agent: '<circle cx="8" cy="4" r="2"/><path d="M8 6v5M5 8h6M8 11l-2.5 3.5M8 11l2.5 3.5"/>',
  env: '<path d="M2 14V6l6-4 6 4v8M6 14V9h4v5"/>',
  screen: '<rect x="1.5" y="2.5" width="13" height="8.5" rx="1"/><path d="M8 11v2.5M5 13.5h6"/>',
  panel: '<path d="M2 3.5h12v9H2zM2 6.5h12"/>',
  prop: '<path d="M8 1.5l6 3.5v6l-6 3.5l-6-3.5v-6zM2 5l6 3.5l6-3.5M8 8.5v6"/>',
  voice: '<path d="M2 8h1.5M5 5v6M8 3v10M11 5.5v5M14 8h-1"/>',
  skill: '<path d="M9 1.5L3.5 9H8l-1 5.5L12.5 7H8z"/>',
  light: '<circle cx="8" cy="7" r="3.5"/><path d="M6.5 12h3M7 14h2"/>',
  anchor: '<circle cx="8" cy="8" r="2"/><path d="M8 2v2M8 12v2M2 8h2M12 8h2"/>',
  folder: '<path d="M1.5 4.5h4l1.5 1.5h7.5v7h-13z"/>',
  file: '<path d="M4 1.5h5l3 3v10H4z"/>',
  term: '<rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M4 6.5 6 8l-2 1.5"/>',
  globe: '<circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c2 1.8 2 10.2 0 12"/>',
};
const svg = (name: string, extra = '') => `<svg viewBox="0 0 16 16" aria-hidden="true"${extra}>${ICONS[name] ?? ICONS.prop}</svg>`;

export function initWorkstation(deps: WorkstationDeps) {
  const { scene, camera, renderer, controls, avatar, ui, connection, workspaceEnv } = deps;
  const body = document.body;
  let xrMode: XRMode = 'passthrough';
  let activeTab: DockTab = 'console';
  let shells: any[] = [];
  let currentSlug = '';
  let currentShellName = 'Agent';
  let brain: any = null;
  let selected: { kind: 'agent' | 'anchor' | 'light' | 'env'; id?: string } = { kind: 'agent' };
  let overlaysOn = true;
  let tool: 'select' | 'move' | 'rotate' = 'select';
  let connected = false;
  let motionFrames = 0;
  let motionFpsShown = 0;
  let motionFpsTimer = performance.now();
  let lastShowing = '';
  let xrCaps = { ar: false, vr: false };
  let entityOnline: boolean | null = null;
  let entityError = '';
  function syncEntity() {
    if (!connected || entityOnline == null) return;
    $('ws-sb-live')!.className = `ws-dot ${entityOnline ? 'on' : 'warn'}`;
    $('ws-sb-live-text')!.textContent = entityOnline ? 'live' : 'entity offline';
    $('ws-sb-live-text')!.parentElement!.title = entityOnline ? 'Connected to the agent' : `The entity is not running${entityError ? ` (${entityError})` : ''}. The scene works; start the entity to talk.`;
  }

  // ── Menus ────────────────────────────────────────────────────────────────
  const menu = $('ws-menu');
  menu?.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest('.ws-menu-btn');
    if (btn) {
      const item = btn.parentElement!;
      const open = item.classList.contains('open');
      menu.querySelectorAll('.ws-menu-item.open').forEach((m) => m.classList.remove('open'));
      if (!open) item.classList.add('open');
      e.stopPropagation();
    }
  });
  menu?.addEventListener('mouseover', (e) => {
    const item = (e.target as HTMLElement).closest('.ws-menu-item');
    if (item && menu.querySelector('.ws-menu-item.open') && !item.classList.contains('open')) {
      menu.querySelectorAll('.ws-menu-item.open').forEach((m) => m.classList.remove('open'));
      item.classList.add('open');
    }
  });
  document.addEventListener('click', (e) => {
    const cmdEl = (e.target as HTMLElement).closest('[data-cmd]') as HTMLElement | null;
    if (cmdEl) runCommand(cmdEl.dataset.cmd!);
    if (!(e.target as HTMLElement).closest('.ws-menu')) menu?.querySelectorAll('.ws-menu-item.open').forEach((m) => m.classList.remove('open'));
  });

  function runCommand(cmd: string) {
    menu?.querySelectorAll('.ws-menu-item.open').forEach((m) => m.classList.remove('open'));
    if (cmd.startsWith('tab:')) return setTab(cmd.slice(4) as DockTab);
    if (cmd.startsWith('panel:')) { if (panels.has(cmd.slice(6))) panels.show(cmd.slice(6)); return; }
    if (cmd.startsWith('env:')) return void loadEnvironment(cmd.slice(4), true);
    switch (cmd) {
      case 'new-agent': $('create-agent-btn')?.click(); break;
      case 'edit-agent': void editAgent(); break;
      case 'reload': location.reload(); break;
      case 'settings': $('settings-btn')?.click(); break;
      case 'undo': void deps.live().undo().then((l: string[]) => { if (!l.length) ui.addNotification('Nothing to undo.'); }); break;
      case 'redo': void deps.live().redo().then((l: string[]) => { if (!l.length) ui.addNotification('Nothing to redo.'); }); break;
      case 'clear-objects': $('settings-clear-objects')?.click(); break;
      case 'clear-drawings': $('settings-clear-drawings')?.click(); break;
      case 'clear-all': $('settings-clear-all')?.click(); break;
      case 'toggle-left': panels.toggleRegion('left'); break;
      case 'toggle-right': panels.toggleRegion('right'); break;
      case 'toggle-dock': panels.toggleRegion('dock'); break;
      case 'reset-layout': panels.reset(); break;
      case 'refocus': ui.refocusBtn?.click(); break;
      case 'fullscreen': $('fullscreen-btn')?.click(); break;
      case 'terminal': $('terminal-toggle')?.click(); break;
      case 'new-screen': deps.screens()?.askNew(); break;
      case 'help-tour': document.dispatchEvent(new Event('ws:tour')); break;
      case 'help-headset': document.dispatchEvent(new Event('ws:pair')); break;
      case 'help-motion': window.open('https://github.com/teamspecterbase/specter/blob/main/docs/motion.md', '_blank', 'noopener'); break;
      case 'help-repo': window.open('https://github.com/teamspecterbase/specter', '_blank', 'noopener'); break;
    }
  }

  // ── Keyboard ─────────────────────────────────────────────────────────────
  document.addEventListener('keydown', (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement)?.tagName) || (e.target as HTMLElement)?.isContentEditable;
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
      if (e.key === '1') { e.preventDefault(); runCommand('toggle-left'); }
      else if (e.key === '2') { e.preventDefault(); runCommand('toggle-right'); }
      else if (e.key.toLowerCase() === 'j') { e.preventDefault(); runCommand('toggle-dock'); }
      else if (e.key === ',') { e.preventDefault(); runCommand('settings'); }
      else if (e.key.toLowerCase() === 'e' && !typing) { e.preventDefault(); runCommand('edit-agent'); }
      else if (e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); runCommand('undo'); }
      else if (e.key.toLowerCase() === 'y' && !typing) { e.preventDefault(); runCommand('redo'); }
      return;
    }
    if (typing || e.altKey) return;
    if (e.repeat) return;
    // WASD and Shift belong to moving through the scene (desktop-navigation.js), so
    // tools sit on the number row, well away from the movement keys.
    if (e.code === 'KeyF') runCommand('refocus');
    else if (TOOL_KEYS[e.code]) setTool(TOOL_KEYS[e.code]);
  });

  // ── Dock tabs ────────────────────────────────────────────────────────────
  const tabHint = $('ws-tab-hint')!;
  const newAgentBtn = $('ws-new-agent')!;
  const storeSearch = $('ws-store-search') as HTMLInputElement;
  function setTab(tab: DockTab) { if (panels.has(tab)) panels.show(tab); }
  function tabShown(tab: DockTab) {
    activeTab = tab;
    tabHint.textContent = tab === 'agents' ? 'Drag an agent into the viewport to place it · click to edit' : '';
    newAgentBtn.style.display = tab === 'agents' ? '' : 'none';
    storeSearch.style.display = tab === 'store' ? '' : 'none';
    if (tab === 'output') body.classList.add('devpanel-open');
    if (tab === 'agents') renderAgents();
    if (tab === 'store') loadStore();
    if (tab === 'memory') renderMemory();
  }
  newAgentBtn.addEventListener('click', () => $('create-agent-btn')?.click());

  const panels = createPanels({ tabShown: (tab) => tabShown(tab as DockTab) });
  const setInspectorTab = (tab: string) => panels.follow(tab);

  // ── Tools ────────────────────────────────────────────────────────────────
  document.querySelectorAll('.ws-rail [data-tool]').forEach((b) => b.addEventListener('click', () => setTool((b as HTMLElement).dataset.tool as any)));
  function setTool(next: typeof tool) {
    tool = next;
    document.querySelectorAll('.ws-rail [data-tool]').forEach((b) => b.classList.toggle('active', (b as HTMLElement).dataset.tool === next));
    renderer.domElement.style.cursor = next === 'select' ? '' : next === 'move' ? 'move' : 'ew-resize';
  }

  // Move / rotate the agent directly in the viewport.
  const raycaster = new THREE.Raycaster();
  const floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  function floorPoint(clientX: number, clientY: number): THREE.Vector3 | null {
    floor.constant = -(avatar.getGroup()?.position.y ?? 0);
    const r = renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const hit = new THREE.Vector3();
    return raycaster.ray.intersectPlane(floor, hit) ? hit : null;
  }
  renderer.domElement.addEventListener('pointerdown', (e) => {
    if (tool === 'select' || e.button !== 0) return;
    const group = avatar.getGroup();
    if (!group || !deps.isAgentSpawned()) return;
    e.preventDefault();
    e.stopPropagation();
    if (controls) controls.enabled = false;
    const startX = e.clientX;
    const startYaw = group.rotation.y;
    const move = (ev: PointerEvent) => {
      if (tool === 'move') {
        const p = floorPoint(ev.clientX, ev.clientY);
        if (p) { deps.living().orders.stop(); avatar.moveTo(new THREE.Vector3(p.x, workspaceEnv.groundHeight(p.x, p.z, group.position.y + 1) ?? group.position.y, p.z)); }
      } else {
        group.rotation.y = startYaw + (ev.clientX - startX) * 0.01;
      }
    };
    const up = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      if (controls) controls.enabled = true;
      deps.onAvatarMoved();
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  }, true);

  // ── View mode: Desktop / VR / Passthrough ────────────────────────────────
  const modeDesktop = $('ws-mode-desktop')!;
  const modeVR = $('ws-mode-vr') as HTMLButtonElement;
  const arBtn = $('ar-btn') as HTMLButtonElement;
  // Passthrough is the shared code's AR button; tag the mode before its handler runs.
  arBtn.addEventListener('click', () => { if (!vrClick) xrMode = 'passthrough'; vrClick = false; }, true);
  let vrClick = false;
  modeVR.addEventListener('click', () => { xrMode = 'vr'; vrClick = true; arBtn.click(); });
  modeDesktop.addEventListener('click', () => { if (body.classList.contains('ar-active')) $('exit-ar-btn')?.click(); });
  function setModeButtons(active: 'desktop' | XRMode) {
    modeDesktop.classList.toggle('on', active === 'desktop');
    modeVR.classList.toggle('on', active === 'vr');
    arBtn.classList.toggle('on', active === 'passthrough');
  }
  new MutationObserver(() => setModeButtons(body.classList.contains('ar-active') ? xrMode : 'desktop')).observe(body, { attributes: true, attributeFilter: ['class'] });
  (async () => {
    try {
      if (navigator.xr) {
        xrCaps.ar = await navigator.xr.isSessionSupported('immersive-ar');
        xrCaps.vr = await navigator.xr.isSessionSupported('immersive-vr');
      }
    } catch { /* not supported */ }
    const any = xrCaps.ar || xrCaps.vr;
    // Both modes run as an immersive-ar session (Quest shows the room only where nothing is drawn).
    modeVR.disabled = !xrCaps.ar;
    arBtn.disabled = !xrCaps.ar;
    const why = window.isSecureContext ? 'No headset on this device. See Help > Open on a headset.' : 'Headsets need the HTTPS address. See Help > Open on a headset.';
    if (!xrCaps.ar) { modeVR.title = why; arBtn.title = why; }
    $('ws-rt-xr')!.textContent = any ? 'available' : 'not on this device';
    $('ws-s-xr')!.textContent = any ? (xrCaps.ar ? 'VR + passthrough' : 'VR only') : 'none (desktop)';
    $('ws-sb-xr')!.textContent = any ? 'OpenXR ready' : 'OpenXR · no headset';
  })();

  // ── Environment ──────────────────────────────────────────────────────────
  const envSelect = $('ws-s-env') as HTMLSelectElement;
  envSelect.addEventListener('change', () => loadEnvironment(envSelect.value, true));
  const envChip = $('ws-chip-env')!;
  const gridChip = $('ws-chip-grid')!;
  const overlayChip = $('ws-chip-overlays')!;
  let gridOn = false;
  envChip.addEventListener('click', () => { workspaceEnv.setVisible(!workspaceEnv.visible); syncChips(); });
  gridChip.addEventListener('click', () => { gridOn = !gridOn; workspaceEnv.setGridVisible(gridOn || !workspaceEnv.hasModel); syncChips(); });
  overlayChip.addEventListener('click', () => { overlaysOn = !overlaysOn; syncChips(); });
  const vrEnvToggle = $('ws-s-vr-env')!;
  vrEnvToggle.addEventListener('click', () => {
    workspaceEnv.showInVR = !workspaceEnv.showInVR;
    vrEnvToggle.classList.toggle('on', workspaceEnv.showInVR);
    vrEnvToggle.setAttribute('aria-pressed', String(workspaceEnv.showInVR));
  });
  function syncChips() {
    envChip.classList.toggle('off', !workspaceEnv.visible || !workspaceEnv.hasModel);
    gridChip.classList.toggle('off', workspaceEnv.hasModel && !gridOn);
    overlayChip.classList.toggle('off', !overlaysOn);
  }

  async function refreshEnvironmentList() {
    const list = await workspaceEnv.list();
    envSelect.innerHTML = list.map((e) => `<option value="${esc(e.slug)}">${esc(e.name)}</option>`).join('');
    if (workspaceEnv.slug) envSelect.value = workspaceEnv.slug;
    const sceneMenu = $('ws-scene-menu');
    if (sceneMenu) {
      sceneMenu.innerHTML = list.map((e) => `<button data-cmd="env:${esc(e.slug)}">${esc(e.name)}</button>`).join('') + '<hr><button data-cmd="tab:store">Get more from the Store…</button>';
    }
    return list;
  }

  async function loadEnvironment(slug: string, frame: boolean) {
    const info = await workspaceEnv.load(slug);
    if (!info) { ui.addNotification(`Environment "${slug}" is not installed.`); return; }
    if (envSelect.value !== slug) envSelect.value = slug;
    gridOn = false;
    syncChips();
    $('ws-crumb-env')!.textContent = info.name.split('·')[0].trim();
    $('ws-s-anchors')!.textContent = String(info.anchors?.length ?? 0);
    renderOutliner();
    if (frame) placeAgentAtSpawn(true);
  }

  /** Put the agent at the environment's spawn point (first visit, or when the scene changes). */
  function placeAgentAtSpawn(force: boolean) {
    const spawn = workspaceEnv.info?.spawn?.agent;
    const group = avatar.getGroup();
    if (!spawn || !group) return false;
    const p = group.position;
    const atOrigin = Math.abs(p.x) < 0.01 && Math.abs(p.z) < 0.01;
    // A saved position only means something in the scene it was saved in.
    let sameScene = true;
    try {
      sameScene = localStorage.getItem('ws:agent-scene') === workspaceEnv.slug;
      localStorage.setItem('ws:agent-scene', workspaceEnv.slug);
    } catch { /* private mode */ }
    if (!force && !atOrigin && sameScene) return false;
    avatar.moveTo(new THREE.Vector3(spawn.position[0], spawn.position[1], spawn.position[2]));
    group.rotation.set(0, spawn.yaw ?? 0, 0);
    frameAgent();
    deps.onAvatarMoved();
    return true;
  }

  function frameAgent() {
    const group = avatar.getGroup();
    if (!group || !controls) return;
    const yaw = group.rotation.y;
    const fwd = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    const right = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
    const target = group.position.clone().add(new THREE.Vector3(0, 1.1, 0));
    camera.position.copy(group.position).addScaledVector(fwd, 2.9).addScaledVector(right, 1.0).add(new THREE.Vector3(0, 1.55, 0));
    controls.target.copy(target);
    controls.update?.();
  }

  // ── Agents ───────────────────────────────────────────────────────────────
  async function loadShells() {
    try {
      const res = await fetch('/api/shells');
      shells = (await res.json())?.shells ?? [];
    } catch { shells = []; }
    if (activeTab === 'agents') renderAgents();
  }

  function renderAgents() {
    const host = $('ws-agent-cards')!;
    const cards = shells.map((s) => {
      const on = s.slug === currentSlug;
      return `<div class="ws-card${on ? ' on' : ''}" draggable="true" data-slug="${esc(s.slug)}" tabindex="0" role="button" aria-label="${esc(s.name)}: drag into the viewport, or press Enter to edit">
        <div class="ws-card-head">
          <div class="ws-card-ico">${MARK}</div>
          <div style="min-width:0"><div class="ws-card-name">${esc(s.name)}</div><div class="ws-card-sub">${esc(s.binding === 'entity' ? 'Entity' : s.binding ?? '')}${s.voice ? ` · ${esc(String(s.voice).replace(/^[a-z]{2}-[A-Z]{2}-/, '').replace(/Neural$/, ''))}` : ''}</div></div>
          <svg class="ws-grip" width="14" height="14" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true"><circle cx="5" cy="3" r="1.1"/><circle cx="9" cy="3" r="1.1"/><circle cx="5" cy="7" r="1.1"/><circle cx="9" cy="7" r="1.1"/><circle cx="5" cy="11" r="1.1"/><circle cx="9" cy="11" r="1.1"/></svg>
        </div>
        <div class="ws-card-desc">${esc(s.description || 'No description yet.')}</div>
        <div class="ws-card-foot"><span class="ws-chip"${on ? ' style="color:var(--ws-accent)"' : ''}>${on ? 'In scene' : 'Ready'}</span><button class="ws-btn" data-edit="${esc(s.slug)}">Edit</button></div>
      </div>`;
    }).join('');
    host.innerHTML = cards + `<button class="ws-card new" data-cmd="new-agent">+ New agent</button>`;
  }

  const agentHost = $('ws-agent-cards')!;
  agentHost.addEventListener('click', (e) => {
    const edit = (e.target as HTMLElement).closest('[data-edit]') as HTMLElement | null;
    if (edit) { editAgent(edit.dataset.edit!); return; }
    const card = (e.target as HTMLElement).closest('.ws-card[data-slug]') as HTMLElement | null;
    if (card) editAgent(card.dataset.slug!);
  });
  agentHost.addEventListener('keydown', (e) => {
    const card = (e.target as HTMLElement).closest('.ws-card[data-slug]') as HTMLElement | null;
    if (card && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); editAgent(card.dataset.slug!); }
  });
  agentHost.addEventListener('dragstart', (e) => {
    const card = (e.target as HTMLElement).closest('.ws-card[data-slug]') as HTMLElement | null;
    if (!card) return;
    e.dataTransfer!.setData('application/x-ws-agent', card.dataset.slug!);
    e.dataTransfer!.effectAllowed = 'copy';
    card.classList.add('dragging');
    $('ws-drop-text')!.textContent = `Release to place ${shells.find((s) => s.slug === card.dataset.slug)?.name ?? 'the agent'}`;
    body.classList.add('ws-dragging-agent');
  });
  agentHost.addEventListener('dragend', (e) => {
    (e.target as HTMLElement).closest('.ws-card')?.classList.remove('dragging');
    body.classList.remove('ws-dragging-agent');
  });
  const vp = document.querySelector('.viewport-container') as HTMLElement;
  vp.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types.includes('application/x-ws-agent')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }
  });
  vp.addEventListener('drop', (e) => {
    const slug = e.dataTransfer?.getData('application/x-ws-agent');
    body.classList.remove('ws-dragging-agent');
    if (!slug) return;
    e.preventDefault();
    const p = floorPoint(e.clientX, e.clientY);
    placeAgent(slug, p);
  });

  function placeAgent(slug: string, at: THREE.Vector3 | null) {
    const group = avatar.getGroup();
    if (at && group) {
      avatar.moveTo(new THREE.Vector3(at.x, workspaceEnv.groundHeight(at.x, at.z, group.position.y + 1) ?? group.position.y, at.z));
      avatar.faceToward(camera.position);
      deps.onAvatarMoved();
    }
    if (slug !== currentSlug) selectShell(slug);
  }

  function selectShell(slug: string) {
    const card = document.querySelector(`.agent-list .agent-card[data-agent="${CSS.escape(slug)}"]`) as HTMLElement | null;
    if (card) card.click();
  }

  /** The editor is a piece of its own, fetched when it is first needed. */
  async function editAgent(slug = currentSlug, page?: any, file?: string) {
    if (!slug) return;
    if (slug !== currentSlug) selectShell(slug);
    try {
      const { openStudio } = await import('./studio/index.js');
      await openStudio({
        avatar, scene, renderer, notify: (t: string) => ui.addNotification(t), openSettings: () => $('settings-btn')?.click(), select: selectShell,
        listChanged: () => { document.dispatchEvent(new Event('ws:agents-changed')); void loadShells(); }, shells: () => shells,
      }, slug, page, file);
    } catch (e: any) { ui.addNotification(`The editor could not be opened: ${e?.message ?? e}`); }
  }
  document.addEventListener('ws:edit-agent', (e: any) => void editAgent(e.detail?.slug, e.detail?.page, e.detail?.file));
  document.addEventListener('ws:agents', () => void loadShells());

  // ── Store ────────────────────────────────────────────────────────────────
  let store: any = { items: [], categories: [] };
  let storeCat = 'All';
  async function loadStore() {
    try {
      const res = await fetch('/api/store', { cache: 'no-store' });
      store = await res.json();
    } catch { store = { items: [] }; }
    renderStore();
  }
  storeSearch.addEventListener('input', () => renderStore());
  $('ws-store-cats')!.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button[data-cat]') as HTMLElement | null;
    if (b) { storeCat = b.dataset.cat!; renderStore(); }
  });
  function renderStore() {
    const items: any[] = store.items ?? [];
    const kinds = ['All', ...Array.from(new Set(items.map((i) => i.category)))];
    $('ws-store-cats')!.innerHTML = kinds.map((k) => {
      const n = k === 'All' ? items.length : items.filter((i) => i.category === k).length;
      return `<button data-cat="${esc(k)}" class="${k === storeCat ? 'on' : ''}">${esc(k)}<span>${n}</span></button>`;
    }).join('');
    const q = storeSearch.value.trim().toLowerCase();
    const shown = items.filter((i) => (storeCat === 'All' || i.category === storeCat) &&
      (!q || `${i.name} ${i.description ?? ''} ${i.category}`.toLowerCase().includes(q)));
    const html = shown.map((i) => {
      const team = i.publisher === 'team';
      // Agents wear the logo, and so does anything without a picture of its own.
      const thumb = i.thumbnail && i.kind !== 'agent' ? `<img src="${esc(i.thumbnail)}" alt="">` : MARK;
      let action = '';
      if (i.installed) {
        action = i.kind === 'environment'
          ? (workspaceEnv.slug === i.slug ? '<b class="installed">In scene</b>' : `<button class="ws-btn" data-use-env="${esc(i.slug)}">Use</button>`)
          : i.kind === 'agent' ? `<button class="ws-btn" data-use-agent="${esc(i.slug)}">${i.slug === currentSlug ? 'In scene' : 'Use'}</button>` : '<b class="installed">Installed</b>';
      } else if (i.url) {
        action = `<a class="ws-btn" href="${esc(i.url)}" target="_blank" rel="noopener">${esc(i.price ?? 'Get')}</a>`;
      } else {
        action = `<b>${esc(i.price ?? 'Free')}</b>`;
      }
      return `<div class="ws-item" title="${esc(i.description ?? '')}">
        <div class="ws-item-thumb${i.kind === 'agent' ? ' agent' : ''}">${thumb}<span class="ws-item-by${team ? ' team' : ''}">${team ? 'Team' : 'Community'}</span></div>
        <div class="ws-item-body"><span class="ws-item-name">${esc(i.name)}</span>
          <div class="ws-item-meta"><span>${esc(i.category)}</span>${action}</div></div>
      </div>`;
    }).join('');
    const note = store.note ? `<div class="ws-store-note">${esc(store.note)}</div>` : '';
    $('ws-store-items')!.innerHTML = (html || '<div class="ws-store-note">Nothing matches.</div>') + note;
  }
  $('ws-store-items')!.addEventListener('click', (e) => {
    const env = (e.target as HTMLElement).closest('[data-use-env]') as HTMLElement | null;
    if (env) { loadEnvironment(env.dataset.useEnv!, true).then(renderStore); return; }
    const ag = (e.target as HTMLElement).closest('[data-use-agent]') as HTMLElement | null;
    if (ag) placeAgent(ag.dataset.useAgent!, null);
  });

  // ── Memory ───────────────────────────────────────────────────────────────
  async function renderMemory() {
    const host = $('ws-memory')!;
    const context = $('context-status')?.textContent?.trim();
    let chats: any[] = [];
    if (currentSlug) {
      try {
        const res = await fetch(`/api/shells/${encodeURIComponent(currentSlug)}/chats`);
        chats = (await res.json())?.chats ?? [];
      } catch { /* none */ }
    }
    const rows = [];
    rows.push(`<div class="ws-memory-row"><span class="ws-chip">context</span><span>${esc(context && context !== 'Context' ? context : 'No turns yet in this conversation.')}</span></div>`);
    rows.push(`<div class="ws-memory-row"><span class="ws-chip">identity</span><span>Long-term memory, relationships and identity live with the entity this agent is paired with, and carry across every surface it uses.</span><button class="ws-btn" data-memory-files style="margin-left:auto">Open its files</button></div>`);
    if (chats.length) {
      rows.push('<span class="ws-lbl" style="margin-top:6px">Conversations on this surface</span>');
      for (const c of chats.slice(0, 12)) {
        rows.push(`<div class="ws-memory-row"><span class="ws-chip mono">${esc(new Date(c.createdAt).toLocaleDateString())}</span><span>${esc(c.title || 'Untitled')} <span style="color:var(--ws-dim)">· ${esc(c.messageCount ?? 0)} messages</span></span></div>`);
      }
    }
    host.innerHTML = rows.join('');
    host.querySelector('[data-memory-files]')?.addEventListener('click', () => void editAgent(currentSlug, 'files', 'knowledge'));
  }

  // ── Outliner ─────────────────────────────────────────────────────────────
  const treeScene = $('ws-tree-scene')!;
  const treePanels = $('ws-tree-panels')!;
  let anchorsOpen = false;
  let lightsOpen = false;
  function node(label: string, opts: { icon?: string; lvl?: number; meta?: string; metaOn?: boolean; twisty?: string; id?: string; sel?: boolean } = {}) {
    return `<button class="ws-node${opts.lvl ? ` lvl${opts.lvl}` : ''}${opts.sel ? ' sel' : ''}"${opts.id ? ` data-node="${esc(opts.id)}"` : ''}>
      <span class="tw">${opts.twisty ?? ''}</span>${opts.icon ? svg(opts.icon) : ''}<span class="nm">${esc(label)}</span>${opts.meta != null ? `<span class="meta${opts.metaOn ? ' on' : ''}">${esc(opts.meta)}</span>` : ''}</button>`;
  }
  function renderOutliner() {
    const info = workspaceEnv.info;
    const parts = [];
    parts.push(node(info?.name?.split('·')[0].trim() ?? 'Scene', { icon: 'folder', twisty: '▾', id: 'env', sel: selected.kind === 'env' }));
    if (info?.model) parts.push(node('Art', { lvl: 1, icon: 'prop', meta: workspaceEnv.visible ? '' : 'hidden', id: 'env' }));
    if (info?.lights?.length) {
      parts.push(node('Lights', { lvl: 1, twisty: lightsOpen ? '▾' : '▸', meta: String(info.lights.length), id: 'toggle-lights' }));
      if (lightsOpen) for (const l of info.lights) parts.push(node(l.name.replace(/_/g, ' '), { lvl: 2, icon: 'light', id: `light:${l.name}`, sel: selected.kind === 'light' && selected.id === l.name }));
    }
    if (info?.anchors?.length) {
      parts.push(node('Prop anchors', { lvl: 1, twisty: anchorsOpen ? '▾' : '▸', meta: String(info.anchors.length), id: 'toggle-anchors' }));
      if (anchorsOpen) for (const a of info.anchors) parts.push(node(a.name.replace(/_/g, ' '), { lvl: 2, icon: 'anchor', id: `anchor:${a.name}`, sel: selected.kind === 'anchor' && selected.id === a.name }));
    }
    const objects = deps.sceneObjects?.getObjectCount?.() ?? 0;
    const screens = deps.screens()?.list() ?? [];
    if (screens.length) parts.push(node('Screens', { lvl: 1, twisty: '▾', meta: String(screens.length) }));
    for (const s of screens) parts.push(node(s.title, { lvl: 2, icon: 'screen', id: `screen:${s.id}` }));
    if (objects) parts.push(node('Spawned objects', { lvl: 1, icon: 'prop', meta: String(objects) }));
    treeScene.innerHTML = parts.join('');
    $('ws-s-objects')!.textContent = String(objects);

    const panels = [];
    if (deps.terminalViewer?.isVisible) panels.push(node('Terminal', { lvl: 1, icon: 'term', id: 'panel:terminal' }));
    if (deps.browserViewer?.isVisible) panels.push(node('Browser', { lvl: 1, icon: 'globe', id: 'panel:browser' }));
    const appCount = deps.appPanels?.getSavedState?.()?.length ?? 0;
    if (appCount) panels.push(node('App panels', { lvl: 1, icon: 'panel', meta: String(appCount) }));
    $('ws-s-panels')!.textContent = String(panels.length + (appCount ? appCount - 1 : 0));
    treePanels.innerHTML = node('Panels', { icon: 'folder', twisty: '▾', meta: panels.length ? '' : 'none' }) + panels.join('');
  }
  treeScene.addEventListener('click', (e) => {
    const n = (e.target as HTMLElement).closest('[data-node]') as HTMLElement | null;
    if (!n) return;
    const id = n.dataset.node!;
    if (id === 'toggle-anchors') { anchorsOpen = !anchorsOpen; renderOutliner(); return; }
    if (id === 'toggle-lights') { lightsOpen = !lightsOpen; renderOutliner(); return; }
    if (id === 'env') { selected = { kind: 'env' }; setInspectorTab('scene'); renderOutliner(); return; }
    const [kind, name] = id.split(':');
    if (kind === 'screen') { deps.screens()?.show(name); return; }
    if (kind === 'anchor') {
      const a = workspaceEnv.anchors.find((x) => x.name === name);
      if (a && controls) {
        selected = { kind: 'anchor', id: name };
        const target = new THREE.Vector3(...a.position);
        controls.target.copy(target);
        const dir = camera.position.clone().sub(target).setY(0).normalize();
        camera.position.copy(target).addScaledVector(dir, 2.2).add(new THREE.Vector3(0, 0.5, 0));
        controls.update?.();
        avatar.setGazeTarget?.(target, 0.8);
        renderOutliner();
      }
    } else if (kind === 'light') {
      const l = workspaceEnv.info?.lights?.find((x) => x.name === name);
      if (l && controls) {
        selected = { kind: 'light', id: name };
        controls.target.set(l.position[0], l.position[1] - 1, l.position[2]);
        controls.update?.();
        renderOutliner();
      }
    }
  });
  treePanels.addEventListener('click', (e) => {
    const n = (e.target as HTMLElement).closest('[data-node]') as HTMLElement | null;
    if (n?.dataset.node === 'panel:terminal') $('terminal-toggle')?.click();
  });
  // Clicking the agent card in the outliner selects the agent in the inspector.
  document.querySelector('.agent-list')?.addEventListener('click', () => { selected = { kind: 'agent' }; deps.living().area.select(true); setInspectorTab('inspector'); renderOutliner(); });

  // ── Inspector: agent ─────────────────────────────────────────────────────
  const px = $('ws-px') as HTMLInputElement, py = $('ws-py') as HTMLInputElement, pz = $('ws-pz') as HTMLInputElement;
  const ry = $('ws-ry') as HTMLInputElement, sc = $('ws-scale') as HTMLInputElement;
  const editing = new Set<HTMLInputElement>();
  for (const input of [px, py, pz, ry, sc]) {
    input.addEventListener('focus', () => editing.add(input));
    input.addEventListener('blur', () => { editing.delete(input); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
    input.addEventListener('change', () => applyTransform());
  }
  function applyTransform() {
    const group = avatar.getGroup();
    if (!group) return;
    const x = parseFloat(px.value), y = parseFloat(py.value), z = parseFloat(pz.value);
    if ([x, y, z].every(Number.isFinite)) avatar.moveTo(new THREE.Vector3(x, y, z));
    const yaw = parseFloat(ry.value);
    if (Number.isFinite(yaw)) group.rotation.y = THREE.MathUtils.degToRad(yaw);
    const s = parseFloat(sc.value);
    if (Number.isFinite(s) && s > 0.05 && s < 20) avatar.setScale(s);
    deps.onAvatarMoved();
  }
  const anchorToggle = $('ws-i-anchor')!;
  anchorToggle.addEventListener('click', () => {
    const m = avatar.getMotion?.();
    if (!m) return;
    m.pinRoot = !m.pinRoot;
  });
  const promptInput = $('ws-i-prompt') as HTMLInputElement;
  const sendPrompt = () => {
    const m = avatar.getMotion?.();
    const text = promptInput.value.trim();
    if (!m || !text) return;
    if (avatar.performMotion(text, 5)) { addBlock('motion', text, 4, true); promptInput.value = ''; }
  };
  $('ws-i-send')!.addEventListener('click', sendPrompt);
  promptInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendPrompt(); });
  const eyes = $('ws-i-eyes')!;
  const syncEyes = () => { const on = deps.living()?.pictures !== false; eyes.classList.toggle('on', on); eyes.setAttribute('aria-pressed', String(on)); };
  eyes.addEventListener('click', () => { deps.living().pictures = !deps.living().pictures; syncEyes(); });
  setTimeout(syncEyes, 0);
  $('ws-i-brain')!.addEventListener('click', () => $('settings-btn')?.click());

  const voicePicker = initVoicePicker({ notify: (t) => ui.addNotification(t), openSettings: () => { $('settings-btn')?.click(); setTimeout(() => $('voice-key')?.focus(), 250); }, onChange: () => { void loadShells(); } });

  async function loadBrain() {
    try {
      const res = await fetch('/api/brain', { cache: 'no-store' });
      brain = await res.json();
    } catch { brain = null; }
    const cfg = brain?.config ?? brain ?? {};
    const providers = brain?.providers ?? [];
    let label = 'Entity default';
    if (cfg.configured) {
      if (cfg.mode === 'local') label = 'Local';
      else if (cfg.mode === 'private') label = 'Private GPU';
      else label = providers.find((p) => p.id === cfg.provider)?.name ?? String(cfg.provider ?? 'API');
    }
    const model = cfg.configured ? (cfg.model || 'provider default') : '';
    $('ws-i-provider')!.textContent = label;
    $('ws-i-model-brain')!.textContent = model || 'set by the entity';
    $('ws-rt-brain')!.textContent = label;
    $('ws-sb-brain')!.textContent = `brain · ${label}`;
  }
  // The settings modal changes the brain; refresh when it closes.
  document.addEventListener('brain-changed', () => { void loadBrain(); });

  $('ws-s-pair')!.addEventListener('click', () => document.dispatchEvent(new Event('ws:pair')));
  async function loadInfo() {
    try {
      const res = await fetch('/api/info', { cache: 'no-store' });
      const info = await res.json();
      const url = info?.networkUrls?.[0];
      $('ws-s-url')!.textContent = url ? typed(url) : 'Start with headset access to get an address (see README).';
      $('ws-s-pair')!.hidden = !url;
    } catch { /* older gateway */ }
  }

  // ── Timeline ─────────────────────────────────────────────────────────────
  const TL_WINDOW = 60; // seconds shown
  const tlStart = performance.now();
  const lanes: Record<string, HTMLElement> = {};
  document.querySelectorAll('#ws-timeline .ws-track').forEach((t) => { lanes[(t as HTMLElement).dataset.lane!] = t as HTMLElement; });
  const blocks: Array<{ el: HTMLElement; lane: string; start: number; end: number; live: boolean }> = [];
  function nowS() { return (performance.now() - tlStart) / 1000; }
  function addBlock(lane: string, label: string, duration: number, live = false, kind?: string) {
    const track = lanes[lane];
    if (!track) return;
    $('ws-tl-empty')?.remove();
    if (live) for (const b of blocks) if (b.lane === lane && b.live) { b.live = false; b.end = Math.min(b.end, nowS()); b.el.classList.remove('live'); }
    const el = document.createElement('div');
    el.className = `ws-block ${kind ?? (lane === 'speech' ? 'speech' : lane === 'tools' ? 'tool' : lane === 'panels' ? 'panel' : '')}${live ? ' live' : ''}`;
    el.textContent = label;
    el.title = label;
    track.appendChild(el);
    const start = nowS();
    blocks.push({ el, lane, start, end: start + Math.max(duration, 0.2), live });
  }
  function layoutTimeline() {
    const t = nowS();
    const t0 = t - TL_WINDOW;
    for (let i = blocks.length - 1; i >= 0; i--) {
      const b = blocks[i];
      if (b.live && b.lane === 'motion') b.end = Math.max(b.end, t);
      if (b.end < t0) { b.el.remove(); blocks.splice(i, 1); continue; }
      const left = Math.max(0, (b.start - t0) / TL_WINDOW) * 100;
      const right = Math.min(1, (b.end - t0) / TL_WINDOW) * 100;
      b.el.style.left = `${left}%`;
      b.el.style.width = `${Math.max(0.4, right - left)}%`;
    }
    const secs = Math.floor(t);
    $('ws-tl-clock')!.textContent = `${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')} / live`;
  }

  connection.onMessage((msg: any) => {
    switch (msg?.type) {
      case 'action:speak':
        if (msg.text) addBlock('speech', msg.text, Math.min(12, 0.4 + String(msg.text).split(/\s+/).length * 0.33));
        break;
      case 'action:speak_stream_start':
        addBlock('speech', '…', 2);
        break;
      case 'action:gesture':
      case 'action:emote':
        addBlock('motion', String(msg.gesture ?? msg.emotion ?? msg.expression ?? 'gesture'), 3);
        break;
      case 'action:body_motion':
        addBlock('motion', String(msg.prompt ?? 'motion').replace(/^A person /i, ''), Number(msg.durationSeconds) || 4);
        break;
      case 'action:walk_to': addBlock('motion', `go to ${msg.target}`, 4); break;
      case 'action:sit_on': addBlock('motion', msg.target ? `sit on ${msg.target}` : 'sit down', 4); break;
      case 'action:stand': addBlock('motion', 'stand up', 2); break;
      case 'action:interact': addBlock('motion', String(msg.motion ?? 'interact').replace(/^A person /i, ''), Number(msg.seconds) || 3); break;
      case 'action:look_around': addBlock('tools', `look ${msg.target || 'ahead'}`, 1.5); break;
      case 'action:move_to':
      case 'action:look_at':
      case 'action:face_user':
        addBlock('motion', msg.type.replace('action:', '').replace('_', ' '), 1.5);
        break;
      case 'action:set_agent_state':
        if (msg.state === 'tool_running' && msg.tool?.name) addBlock('tools', msg.tool.name, 2);
        break;
      case 'action:show_panel':
      case 'action:open_browser':
      case 'action:play_youtube':
      case 'action:terminal_output':
        addBlock('panels', String(msg.title ?? msg.url ?? msg.type.replace('action:', '').replace('_', ' ')), 4);
        setTimeout(renderOutliner, 300);
        break;
      case 'action:spawn_object':
      case 'action:spawn_toy':
      case 'action:spawn_text':
      case 'action:remove_object':
      case 'action:clear_objects':
        setTimeout(renderOutliner, 300);
        break;
      case 'shell:entity':
        entityOnline = Boolean(msg.connected);
        entityError = String(msg.error ?? '');
        syncEntity();
        document.dispatchEvent(new Event('ws:entity'));
        break;
      case 'shell:config':
        currentSlug = msg.shell?.slug ?? currentSlug;
        currentShellName = msg.shell?.name ?? currentShellName;
        $('ws-crumb-agent')!.textContent = currentShellName;
        $('ws-i-model')!.textContent = String(msg.shell?.model ?? '—').split('/').pop();
        $('ws-i-motion')!.textContent = msg.shell?.motion?.source === 'stream' ? 'live stream' : 'clips';
        voicePicker.setAgent(currentSlug);
        if (activeTab === 'agents') renderAgents();
        break;
      case 'shell:voice_problem':
        ui.addNotification(`${msg.message}. Using a free voice for now.`);
        break;
    }
  });
  connection.onStatusChange((status: string) => {
    connected = status === 'connected';
    $('ws-sb-live')!.className = `ws-dot ${connected ? 'on' : status === 'connecting' ? 'warn' : 'bad'}`;
    $('ws-sb-live-text')!.textContent = connected ? 'live' : status;
    if (connected) { loadBrain(); loadShells(); setTimeout(syncEntity, 50); }
    else entityOnline = null;
  });

  // ── Per-frame: inspector values, overlay label, camera readout, gizmo ────
  const label = $('ws-agent-label')!;
  const camReadout = $('ws-cam-readout')!;
  const gz = { x: $('ws-gz-x')!, y: $('ws-gz-y')!, z: $('ws-gz-z')! };
  const tag = new THREE.Vector3();
  let slowTick = 0;

  function update(dt: number) {
    const group = avatar.getGroup();
    const m = avatar.getMotion?.();
    slowTick += dt;

    if (group) workspaceEnv.followShadow(group.position);

    // Name tag at the feet, for an agent that is selected or pointed at
    const area = deps.living()?.area;
    if (group && area && overlaysOn && (area.selected || area.hovered) && deps.isAgentSpawned() && !body.classList.contains('ar-active')) {
      const v = tag.copy(group.position).project(camera);
      const r = renderer.domElement.getBoundingClientRect();
      if (v.z < 1 && v.z > -1 && Math.abs(v.x) < 1.1) {
        label.hidden = false;
        label.classList.toggle('hint', !area.selected);
        label.style.left = `${(v.x * 0.5 + 0.5) * r.width}px`;
        // In first person the feet are often below the frame; keep the tag readable.
        label.style.top = `${Math.min((-v.y * 0.5 + 0.5) * r.height + 12, r.height - 74)}px`;
        const doing = m?.showing || '';
        const text = `${esc(currentShellName)}${doing ? ` <span>· ${esc(doing.replace(/^A person (is )?/i, '').replace(/\.$/, ''))}</span>` : ''}`;
        if (label.innerHTML !== text) label.innerHTML = text;
      } else label.hidden = true;
    } else label.hidden = true;

    if (slowTick < 0.2) return;
    slowTick = 0;
    layoutTimeline();

    // Camera readout + gizmo
    const cp = camera.position;
    camReadout.textContent = `cam  ${fmt(cp.x)}  ${fmt(cp.y)}  ${fmt(cp.z)} · fov ${Math.round(camera.fov)}`;
    const q = camera.quaternion.clone().invert();
    const axis = (v: THREE.Vector3, el: HTMLElement) => { v.applyQuaternion(q); el.setAttribute('d', `M27 27L${27 + v.x * 17} ${27 - v.y * 17}`); };
    axis(new THREE.Vector3(1, 0, 0), gz.x); axis(new THREE.Vector3(0, 1, 0), gz.y); axis(new THREE.Vector3(0, 0, 1), gz.z);

    // Inspector transform
    if (group) {
      if (!editing.has(px)) px.value = fmt(group.position.x);
      if (!editing.has(py)) py.value = fmt(group.position.y);
      if (!editing.has(pz)) pz.value = fmt(group.position.z);
      if (!editing.has(ry)) ry.value = String(Math.round(THREE.MathUtils.radToDeg(group.rotation.y)));
      if (!editing.has(sc)) sc.value = fmt(avatar.getScale?.() ?? 1);
    }

    // Motion
    const now = performance.now();
    if (now - motionFpsTimer > 1000) {
      const received = m?.framesReceived ?? 0;
      motionFpsShown = Math.round(((received - motionFrames) * 1000) / (now - motionFpsTimer));
      motionFrames = received;
      motionFpsTimer = now;
    }
    if (m) {
      const st = m.status;
      const live = st === 'streaming';
      const engine = m.engine === 'ardy' ? 'ARDY' : m.engine === 'builtin' ? 'built-in' : m.engine || 'live';
      $('ws-i-retarget')!.textContent = m.skeletonName ? `${m.skeletonName} → Mixamo` : '—';
      $('ws-i-rig')!.textContent = m.mappedBones ? `Mixamo · ${m.mappedBones} mapped` : 'Mixamo';
      $('ws-i-motion')!.textContent = live ? `${engine}, live` : st === 'connected' ? 'connected, buffering' : 'motion service offline';
      const intent = m.showing || m.intent || '—';
      const iEl = $('ws-i-intent')!;
      iEl.textContent = intent; iEl.title = intent;
      anchorToggle.classList.toggle('on', !m.pinRoot);
      anchorToggle.setAttribute('aria-pressed', String(!m.pinRoot));
      $('ws-rt-motion')!.textContent = live ? `streaming · ${motionFpsShown} fps` : st;
      $('ws-rt-skeleton')!.textContent = m.skeletonName ? `${m.skeletonName}` : '—';
      $('ws-sb-motion')!.textContent = live ? `motion · ${engine}` : 'motion offline';
      $('ws-sb-fps')!.textContent = live ? `${motionFpsShown} fps` : '— fps';
      if (m.showing && m.showing !== lastShowing) { lastShowing = m.showing; addBlock('motion', m.showing.replace(/^A person /i, '').replace(/\.$/, ''), 2, true); }
    } else {
      $('ws-i-rig')!.textContent = group ? 'clips' : '—';
      $('ws-i-retarget')!.textContent = 'none (clip animation)';
      $('ws-rt-motion')!.textContent = 'clips';
      $('ws-sb-motion')!.textContent = 'motion · clips';
    }
    // Inspector status mirrors the connection dot
    $('ws-sb-saved')!.textContent = workspaceEnv.loading ? 'loading scene…' : 'ready';
  }

  // ── Startup ──────────────────────────────────────────────────────────────
  syncChips();
  loadInfo();
  loadBrain();
  loadShells();
  refreshEnvironmentList().then(async (list) => {
    const saved = (workspaceEnv.constructor as any).savedChoice?.();
    const choice = list.find((e) => e.slug === saved)?.slug ?? list.find((e) => e.slug === 'bistro')?.slug ?? list[0]?.slug;
    if (choice) await loadEnvironment(choice, false);
    renderOutliner();
  });
  workspaceEnv.onChange = () => { renderOutliner(); deps.live().sceneLoaded(); };
  setInterval(renderOutliner, 4000);

  panels.render();

  return {
    update,
    /** Called once the agent's body exists, so it can be placed in the environment. */
    onAgentSpawned() {
      if (!workspaceEnv.info) {
        const wait = setInterval(() => { if (workspaceEnv.info) { clearInterval(wait); placeAgentAtSpawn(false) || frameAgent(); } }, 200);
        setTimeout(() => clearInterval(wait), 15000);
      } else if (!placeAgentAtSpawn(false)) {
        // keep the saved position
      }
    },
    /** Which immersive mode the user picked (VR keeps the environment; passthrough hides it). */
    xrMode: () => xrMode,
    tool: () => tool,
    // For commands from outside (live-control.ts)
    runCommand, loadEnvironment: (slug: string) => loadEnvironment(slug, true), selectShell,
    activeTab: () => activeTab, panels,
    commandNames: () => [...new Set([...document.querySelectorAll<HTMLElement>('[data-cmd]')].map((b) => b.dataset.cmd!))],
    note: (text: string) => addBlock('tools', text, 2),
    agentMoved: () => deps.onAvatarMoved(),
    sceneChanged: () => renderOutliner(),
    refresh: () => { loadBrain(); loadShells(); void voicePicker.setAgent(currentSlug); if (activeTab === 'store') loadStore(); renderOutliner(); },
    frameAgent,
  };
}
