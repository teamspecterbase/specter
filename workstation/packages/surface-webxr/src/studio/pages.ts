/** The forms of the agent editor. Every control changes one setting in one of the agent's files. */
import type { FileDoc, Path } from './doc.js';
import type { Studio } from './index.js';
import { button, h, icon, listEditor, numberInput, row, section, segmented, select, slider, textArea, textInput, toggle } from './ui.js';

export type PageId = 'profile' | 'personality' | 'story' | 'brain' | 'own' | 'body' | 'files';
type BrainKind = 'api' | 'local' | 'private';

export const PAGES: Array<{ id: PageId; label: string; about: string; mind?: boolean }> = [
  { id: 'profile', label: 'Overview', about: 'Who this is, at a glance' },
  { id: 'personality', label: 'Personality', about: 'Temper, reactions and way of talking', mind: true },
  { id: 'story', label: 'Values and story', about: 'What it stands for, where it comes from and what it cares about', mind: true },
  { id: 'brain', label: 'Brain', about: 'How it thinks, for each kind of brain' },
  { id: 'own', label: 'On its own', about: 'What it does when nobody is talking to it', mind: true },
  { id: 'body', label: 'Body and voice', about: 'How it looks, sounds and moves' },
  { id: 'files', label: 'Files', about: 'Everything, as text' },
];

/** The page a setting is edited on, to lead there when something about it is wrong. */
export function pageOf(file: string, path: Path): PageId {
  const [a, b] = path;
  if (file === 'body') return a === 'name' || a === 'description' ? 'profile' : ['model', 'scale', 'look', 'motion', 'voice', 'behaviorPack', 'usePrivateModel'].includes(String(a)) || (a === 'binding' && b === 'system') ? 'body' : 'files';
  if (file !== 'character') return 'files';
  if (a === 'personality') return b === 'backstory' ? 'story' : 'personality';
  if (a === 'values' || a === 'boundaries' || (a === 'drives' && b === 'curiosity_topics')) return 'story';
  if (a === 'cognition') return 'brain';
  if (a === 'autonomy' || a === 'automations' || a === 'drives') return 'own';
  return 'files';
}

const pct = { min: 0, max: 1, step: 0.01, show: (v: number) => String(Math.round(v * 100)), read: (v: number) => v / 100 };
const TRAITS: Array<[string, string, string, string, string]> = [
  ['curiosity', 'Curiosity', 'settled', 'always digging', 'Also how fast it gets restless when nothing happens.'],
  ['warmth', 'Warmth', 'reserved', 'tender', 'How close it lets people come.'],
  ['assertiveness', 'Assertiveness', 'yielding', 'unbending', 'How firmly it holds its ground.'],
  ['humor', 'Humor', 'earnest', 'always joking', 'How readily it finds the funny side.'],
  ['openness', 'Openness', 'guarded', 'an open book', 'How much it shares, and how willing it is to try things.'],
  ['neuroticism', 'Sensitivity', 'unshakeable', 'easily shaken', 'How much things get under its skin.'],
  ['conscientiousness', 'Conscientiousness', 'loose', 'meticulous', 'How careful and thorough it is.'],
];
const RESPONSES: Array<[string, string, string]> = [
  ['conflict_response', 'When someone clashes with it', 'e.g. stays calm and asks what is really going on'],
  ['criticism_response', 'When someone finds fault', 'e.g. asks for specifics and admits what is true'],
  ['affection_response', 'When someone is kind to it', 'e.g. goes quiet, then does something kind back'],
  ['boredom_response', 'When nothing happens', 'e.g. starts something new'],
];
const nice = (key: string) => { const s = key.replace(/[_-]+/g, ' ').trim(); return s.charAt(0).toUpperCase() + s.slice(1); };
const slug = (label: string) => label.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '');

export function renderPage(s: Studio, id: PageId): Node[] {
  switch (id) {
    case 'profile': return profile(s);
    case 'personality': return personality(s);
    case 'story': return story(s);
    case 'brain': return brain(s);
    case 'own': return own(s);
    case 'body': return body(s);
    default: return [];
  }
}

/** Read and write one setting. */
function use(s: Studio, file: FileDoc) {
  return {
    get: <T>(path: Path, fallback: T): T => { const v = file.get<T>(path); return v === undefined || v === null ? fallback : v; },
    text: (path: Path): string => String(file.get(path) ?? ''),
    set: (path: Path, value: unknown) => s.edit(file, () => file.set(path, value)),
    list: (path: Path): string[] => { const v = file.get<unknown[]>(path); return Array.isArray(v) ? v.map(String) : []; },
    setList: (path: Path, items: string[]) => s.edit(file, () => file.setList(path, items)),
    at: (path: Path) => ({ file: file.info.id, at: path }),
  };
}

// ── Overview ────────────────────────────────────────────────────────────────
function profile(s: Studio): Node[] {
  const b = use(s, s.file('body')!), st = s.state;
  const born = s.file('character')?.get<string>(['created']);
  const age = born ? ageOf(born) : '';
  const out: Node[] = [
    section('Identity', null,
      row('Name', 'What it is called in the scene.', textInput(b.text(['name']), (v) => { b.set(['name'], v); s.renamed(); }, { max: 80 }), b.at(['name'])),
      row('Description', 'One line about it, for the agent list.', textArea(b.text(['description']), (v) => b.set(['description'], v.replace(/\s*\n\s*/g, ' ')), { rows: 2 }), { ...b.at(['description']), wide: true })),
  ];
  if (s.mind === 'entity') {
    const facts: Array<[string, Node | string]> = st ? [
      ['Name', st.name + (age ? `, ${age} old` : '')],
      ['Thinks with', brainLine(s)],
      ['Interests', `${st.topics.length}${st.topics.length ? `, such as ${st.topics.slice(0, 2).map((t) => `“${short(t, 42)}”`).join(' and ')}` : ''}`],
      ['Has changed by itself', grownText(s)],
    ] : [];
    out.push(section('Mind', s.shared.length > 1
      ? `${listOf(s.shared)} are different bodies of one mind. What you change under Personality, Values and story, Brain and On its own counts for all of them.`
      : 'Its character, memory and relationships. They stay with it whatever brain it thinks with.',
    st ? h('dl', { class: 'st-facts' }, facts.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])) : s.offlineNote()));
  } else {
    out.push(section('Mind', 'This one has no memory and no character file: a model answers with the text you give it under Body and voice.',
      h('p', { class: 'st-note' }, 'To give it a mind, set binding › type to entity in its Body file.')));
  }
  out.push(section('This agent', null, h('div', { class: 'st-actions' },
    button('Duplicate', () => void s.duplicate(), { icon: 'copy' }),
    button('Save a copy of its files', () => void s.exportFiles(), { icon: 'download' }),
    button('Remove', () => void s.remove(), { icon: 'trash', kind: 'danger', disabled: s.shipped, title: s.shipped ? 'It comes with the app, so it stays. You can change everything about it.' : undefined }))));
  return out;
}
const short = (t: string, n: number) => (t.length > n ? `${t.slice(0, n).replace(/[\s,]+\S*$/, '')}…` : t);
export const listOf = (names: string[]) => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
function ageOf(iso: string): string {
  const days = Math.floor((Date.now() - Date.parse(iso)) / 864e5);
  if (!Number.isFinite(days) || days < 0) return '';
  const say = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  return days < 60 ? say(days, 'day') : days < 730 ? say(Math.floor(days / 30.44), 'month') : say(Math.floor(days / 365.25), 'year');
}
const KIND: Record<BrainKind, string> = { api: 'API', local: 'Local model', private: 'Private GPU' };
function brainLine(s: Studio): string {
  return s.state ? `${s.state.model || 'no model yet'} · ${{ api: 'through an API', local: 'on this computer', private: 'on your private GPU' }[s.state.brain as BrainKind]}` : '';
}

/** What the agent became since its file was written, or an empty list. */
function grown(s: Studio): string[] {
  const c = s.file('character'), st = s.state;
  if (!c || !st) return [];
  const written = c.get<Record<string, number>>(['personality', 'core_traits']) ?? {}, topics = (c.get<string[]>(['drives', 'curiosity_topics']) ?? []).map(String);
  return [
    ...Object.entries(st.traits).filter(([k, v]) => k in written && Math.abs(Number(written[k]) - v) >= 0.005 && !c.dirty).map(([k]) => k),
    ...st.topics.filter((t) => !topics.includes(t)),
  ];
}
function grownText(s: Studio): Node | string {
  const n = grown(s).length;
  if (!n) return 'Not yet. Traits and interests shift a little as it lives.';
  return h('span', {}, `${n} ${n === 1 ? 'thing' : 'things'} `, h('button', { type: 'button', class: 'st-link', onclick: () => void s.forgetGrowth() }, 'Go back to how it was written'));
}

// ── Personality ─────────────────────────────────────────────────────────────
function personality(s: Studio): Node[] {
  const c = s.file('character')!, u = use(s, c), T = ['personality', 'core_traits'], P = ['personality', 'behavioral_patterns'], V = ['personality', 'voice'];
  const traits = u.get<Record<string, number>>(T, {}), known = TRAITS.map((t) => t[0]);
  const drift = (key: string) => { const live = s.state?.traits[key]; return live != null && !c.dirty && Math.abs(live - Number(traits[key])) >= 0.005 ? live : null; };
  const traitRow = (key: string, label: string, low: string, high: string, about: string, own = false) => {
    const live = drift(key);
    return row(label, [about, live != null && h('span', { class: 'st-drift' }, `${about ? ' ' : ''}By itself it has moved to ${pct.show(live)}.`)],
      slider(Number(traits[key] ?? 0.5), (v) => u.set([...T, key], round(v)), { ...pct, low, high, live }),
      { ...u.at([...T, key]), tag: own && h('button', { type: 'button', class: 'st-link st-remove', onclick: () => { u.set([...T, key], undefined); s.render(); } }, 'Remove') });
  };
  const custom = Object.keys(traits).filter((k) => !known.includes(k));
  const patterns = u.get<Record<string, string>>(P, {}), more = Object.keys(patterns).filter((k) => !RESPONSES.some((r) => r[0] === k));
  const swears = u.get(['personality', 'voice', 'profanity'], false) === true;
  const voiceText = (key: string, label: string, about: string, placeholder: string) => row(label, about, textInput(plain(u.text([...V, key])), (v) => u.set([...V, key], v || undefined), { placeholder }), u.at([...V, key]));
  return [
    ...s.sharedNote(),
    section('Temper', 'Where it starts from. These move by a hair now and then as it lives; the small mark shows where one has got to.',
      TRAITS.map(([key, label, low, high, about]) => traitRow(key, label, low, high, about)),
      custom.map((key) => traitRow(key, nice(key), 'little', 'a lot', '', true)),
      adder(s, 'Add a trait', 'Name it, such as patience', (name) => { if (slug(name) in traits) return; u.set([...T, slug(name)], 0.5); })),
    section('Reactions', 'What it tends to do. A few words are enough.',
      RESPONSES.map(([key, label, placeholder]) => row(label, null, textInput(plain(u.text([...P, key])), (v) => u.set([...P, key], v || undefined), { placeholder }), { ...u.at([...P, key]), wide: true })),
      more.map((key) => row(nice(key), null, textInput(plain(u.text([...P, key])), (v) => u.set([...P, key], v), {}), { ...u.at([...P, key]), wide: true, tag: h('button', { type: 'button', class: 'st-link st-remove', onclick: () => { u.set([...P, key], undefined); s.render(); } }, 'Remove') })),
      adder(s, 'Add a situation', 'Name it, such as when it is late', (name) => { if (slug(name) in patterns) return; u.set([...P, slug(name)], ''); })),
    section('Way of talking', null,
      voiceText('vocabulary_level', 'Words', 'The words it reaches for.', 'e.g. plain and exact'),
      voiceText('sentence_style', 'Sentences', 'How it builds them.', 'e.g. short, with room to breathe'),
      voiceText('humor_style', 'Jokes', 'What kind, if any.', 'e.g. dry, never at your expense'),
      row('Feeling in its words', null, slider(u.get([...V, 'emotional_expressiveness'], 0.5), (v) => u.set([...V, 'emotional_expressiveness'], round(v)), { ...pct, low: 'even', high: 'on its sleeve' }), u.at([...V, 'emotional_expressiveness'])),
      row('Swears', null, toggle(swears, (on) => { u.set([...V, 'profanity'], on); s.render(); }, 'Swears'), u.at([...V, 'profanity'])),
      swears && voiceText('profanity_level', 'How much', null as any, 'e.g. now and then, for force')),
    section('Habits of speech', 'It keeps to every one of these, always. They win over everything above.',
      h('div', { data: { file: 'character', at: JSON.stringify([...V, 'quirks']) } }, listEditor(u.list([...V, 'quirks']), (v) => u.setList([...V, 'quirks'], v), { add: 'Add a habit', placeholder: 'e.g. never starts with a compliment', label: 'Habits of speech' }), h('div', { class: 'st-err', role: 'alert' }))),
  ];
}
const round = (v: number) => Math.round(v * 100) / 100;
/** terse_when_angry reads better as words; it is only written back once someone changes it. */
const plain = (v: string) => (/^[a-z0-9]+(_[a-z0-9]+)+$/i.test(v) ? v.replace(/_/g, ' ') : v);

function adder(s: Studio, label: string, placeholder: string, add: (name: string) => void): HTMLElement {
  const host = h('div', { class: 'st-adder' });
  const start = () => host.replaceChildren(h('button', { type: 'button', class: 'st-add', onclick: edit }, icon('plus'), label));
  const edit = () => {
    const take = () => { if (slug(input.value)) { add(input.value); s.render(); } else start(); };
    const input = h('input', { type: 'text', class: 'st-input', placeholder, maxLength: 60, 'aria-label': label, onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') take(); if (e.key === 'Escape') { e.stopPropagation(); start(); } } });
    host.replaceChildren(input, button('Add', take, { kind: 'primary' }), button('Cancel', start, { kind: 'quiet' }));
    input.focus();
  };
  start();
  return host;
}

// ── Values and story ────────────────────────────────────────────────────────
function story(s: Studio): Node[] {
  const c = s.file('character')!, u = use(s, c), topics = u.list(['drives', 'curiosity_topics']);
  const list = (path: Path, add: string, placeholder: string, label: string, used?: number) =>
    h('div', { data: { file: 'character', at: JSON.stringify(path) } }, listEditor(u.list(path), (v) => u.setList(path, v), { add, placeholder, label, used }), h('div', { class: 'st-err', role: 'alert' }));
  const picked = !c.dirty && s.state ? s.state.topics.filter((t) => !topics.includes(t)) : [];
  const keep = (t: string) => { u.setList(['drives', 'curiosity_topics'], [...u.list(['drives', 'curiosity_topics']), t]); s.render(); };
  return [
    ...s.sharedNote(),
    section('What it stands for', 'It weighs these when things pull in different directions.', list(['values'], 'Add a value', 'e.g. honesty, also when it costs something', 'Values')),
    section('What it will not do', null, list(['boundaries'], 'Add a line it does not cross', 'e.g. never invents a result', 'Boundaries')),
    section('Backstory', 'Where it comes from. It treats this as its own past, not as something you two lived through.',
      h('div', { data: { file: 'character', at: JSON.stringify(['personality', 'backstory']) } },
        textArea(u.text(['personality', 'backstory']).replace(/\n$/, ''), (v) => u.set(['personality', 'backstory'], v ? `${v}\n` : ''), { rows: 8, placeholder: 'Write it the way you would tell it.', count: { max: 2400, over: 'It only has the first 2,400 in mind while it talks.' } }), h('div', { class: 'st-err', role: 'alert' }))),
    section('What it cares about', 'It comes back to these by itself. The first 14 are on its mind in every conversation.',
      list(['drives', 'curiosity_topics'], 'Add an interest', 'e.g. why cities sound different at night', 'Interests', 14),
      picked.length > 0 && h('div', { class: 'st-picked' }, h('span', { class: 'st-help' }, 'Picked up by itself'), picked.map((t) =>
        h('span', { class: 'st-chip' }, t, h('button', { type: 'button', class: 'st-link', title: 'Write it into the list', onclick: () => keep(t) }, 'Keep for good'))))),
  ];
}

// ── Brain ───────────────────────────────────────────────────────────────────
function brain(s: Studio): Node[] {
  const st = s.state, kind = st?.brain as BrainKind | undefined;
  const now = section('In use now', null, h('div', { class: 'st-brain' },
    h('div', { class: 'st-brain-ico' }, icon('brain')),
    h('div', {}, h('b', {}, s.brainModel() || 'No brain yet'), h('span', {}, s.brainWhere())),
    button(s.brainModel() ? 'Change brain' : 'Choose a brain', () => s.openBrainSettings())),
  h('p', { class: 'st-help' }, 'You pick the brain in Settings: a provider’s API, a model on this computer, or a GPU of your own elsewhere. The character stays the same.'));
  if (s.mind !== 'entity') {
    const b = use(s, s.file('body')!);
    return [now, section('Model', 'This agent has no mind of its own, so a model answers directly.',
      row('Model', 'Empty means the one from WORKSTATION_INFERENCE_MODEL.', textInput(b.text(['binding', 'model']), (v) => b.set(['binding', 'model'], v || undefined), { mono: true }), b.at(['binding', 'model'])))];
  }
  const c = s.file('character');
  if (!c?.loaded || !st) return [now, section('How it thinks', null, s.offlineNote())];
  const u = use(s, c), C = ['cognition'], tab = s.brainTab as 'all' | BrainKind, base = tab === 'all' ? C : [...C, 'by_brain', tab];

  /** A setting that every brain shares, or that one of them has for itself. */
  function shared<T>(key: string, label: string, about: string | null, fallback: T, make: (value: T, change: (v: T) => void) => HTMLElement): HTMLElement {
    const all = u.get<T>([...C, key], fallback), mine = tab === 'all' ? undefined : c!.get<T>([...base, key]), has = mine !== undefined && mine !== null;
    const tag = tab === 'all' ? others(key) : has
      ? h('button', { type: 'button', class: 'st-tag on', title: 'Use the shared value again', onclick: () => { u.set([...base, key], undefined); s.render(); } }, 'Own value', icon('close'))
      : h('span', { class: 'st-tag', title: 'Changing it here gives this brain a value of its own' }, 'Shared');
    const el = row(label, about, make(has ? mine as T : all, (v) => { u.set([...base, key], v); if (tab !== 'all' && !has) markOwn(el, key); }), { ...u.at([...base, key]), tag });
    return el;
  }
  const others = (key: string) => {
    const who = (['api', 'local', 'private'] as BrainKind[]).filter((k) => c.get([...C, 'by_brain', k, key]) != null);
    return who.length > 0 && h('span', { class: 'st-tag', title: 'Set on its own tab' }, `Different for ${listOf(who.map((k) => ({ api: 'API', local: 'local', private: 'private GPU' })[k]))}`);
  };
  const markOwn = (el: HTMLElement, key: string) => el.querySelector('.st-tag')?.replaceWith(h('button', { type: 'button', class: 'st-tag on', onclick: () => { u.set([...base, key], undefined); s.render(); } }, 'Own value', icon('close')));
  const ignored = tab !== 'local' && tab !== 'private' && !st.takesTemperature && kind === 'api';
  const tabs = segmented(tab, [{ value: 'all', label: 'Every brain' }, ...(['api', 'local', 'private'] as BrainKind[]).map((k) => ({ value: k, label: KIND[k], dot: k === kind }))], (v) => { s.brainTab = v; s.render(); }, 'Kind of brain');
  const intro = { all: 'What counts whichever brain it uses. Give one kind its own values on the other tabs.', api: 'Counts while it thinks with a provider such as Anthropic, OpenAI or OpenRouter. Every token costs money here.', local: 'Counts while it thinks with Ollama on this computer. Graphics memory is the limit here.', private: 'Counts while it thinks on your own remote GPU.' }[tab];
  return [
    ...s.sharedNote(), now,
    section('How it thinks', intro, tabs,
      shared<number>('temperature', 'Looseness', ignored ? `${s.brainProvider()} models set this themselves, so it does nothing with the brain in use.` : 'Steady gives you the expected word, loose gives you surprises.', 0.7,
        (v, set) => slider(v, (x) => set(round(x)), { min: 0, max: 1.5, step: 0.01, low: 'steady', high: 'loose', show: (x) => x.toFixed(2) })),
      shared<boolean>('thinking_mode', 'Reasons before it answers', 'Better on hard questions, slower on easy ones. Only counts for models that can.', false, (v, set) => toggle(v, set, 'Reasons before it answers')),
      row('Conversation it keeps in mind', 'In Settings, under Model use.', button('Open Settings', () => s.openBrainSettings())),
      shared<number>('deliberate_max_tokens', 'Longest reply', 'A token is about three quarters of a word.', 4096, (v, set) => numberInput(v, set, { min: 128, max: 128000, unit: 'tokens' })),
      shared<boolean>('use_api_tools', 'Can use tools', 'Without them it can only talk. Turn this off for a local model that writes tool calls as text.', true, (v, set) => toggle(v, set, 'Can use tools')),
      shared<number>('tool_continuation_rounds', 'Steps in one go', 'How long it may keep working on one request before it reports back.', 12, (v, set) => slider(v, set, { min: 1, max: 64, step: 1 })),
      shared<number>('message_budget_per_turn', 'Messages in one go', 'How many it may send you while it works.', 12, (v, set) => slider(v, set, { min: 1, max: 40, step: 1 }))),
    tab === 'all' && section('Attention', null,
      row('Full attention to everything', 'Off: a short hello gets a quick reply without tools.', toggle(u.get([...C, 'always_deliberate'], false), (v) => u.set([...C, 'always_deliberate'], v), 'Full attention to everything'), u.at([...C, 'always_deliberate'])),
      row('Uses its character word for word', 'Off: the model first rewrites the character as a self-portrait. That reads richer, and costs an extra call now and then.', toggle(u.get([...C, 'fast_deliberate_mode'], false), (v) => u.set([...C, 'fast_deliberate_mode'], v), 'Uses its character word for word'), u.at([...C, 'fast_deliberate_mode']))),
    tab === 'local' && section('Model on this computer', null,
      row('Without a choice in Settings', 'The Ollama model it starts with while you have not picked a brain.', textInput(u.text([...C, 'deliberate_model']), (v) => { u.set([...C, 'deliberate_model'], v); u.set([...C, 'reflex_model'], v); }, { mono: true, options: s.localModels }), u.at([...C, 'deliberate_model']))),
  ].filter(Boolean) as Node[];
}

// ── On its own ──────────────────────────────────────────────────────────────
function own(s: Studio): Node[] {
  const c = s.file('character')!, u = use(s, c), A = ['autonomy'], on = u.get([...A, 'enabled'], false);
  const minutes = (path: Path, fallback: number, per: number, o: { min: number; max: number }) => numberInput(Math.round((u.get(path, fallback) / per) * 10) / 10, (v) => u.set(path, Math.round(v * per)), { ...o, unit: 'min', whole: false });
  const flag = (key: string, label: string, about: string | null, fallback = false) => row(label, about, toggle(u.get([...A, key], fallback), (v) => u.set([...A, key], v), label), u.at([...A, key]));
  return [
    ...s.sharedNote(),
    section('Waking up', 'From time to time it wakes, thinks, and may do or say something. With a paid brain each wake costs a little; the daily limit in Settings holds here too.',
      row('Wakes by itself', null, toggle(on, (v) => { u.set([...A, 'enabled'], v); s.render(); }, 'Wakes by itself'), u.at([...A, 'enabled'])),
      on && [
        row('Shortest time between', 'It picks a moment between the two.', minutes([...A, 'base_wake_interval_min'], 20, 1, { min: 1, max: 10080 }), u.at([...A, 'base_wake_interval_min'])),
        row('Longest time between', null, minutes([...A, 'base_wake_interval_max'], 45, 1, { min: 2, max: 20160 }), u.at([...A, 'base_wake_interval_max'])),
        row('Never sooner than', 'Holds for every reason to wake, also the ones below.', minutes([...A, 'min_cycle_gap_seconds'], 600, 60, { min: 0, max: 10080 }), u.at([...A, 'min_cycle_gap_seconds'])),
        row('Works for up to', 'Rounds it may keep going once awake.', slider(u.get([...A, 'wake_session_max_rounds'], 1), (v) => u.set([...A, 'wake_session_max_rounds'], v), { min: 1, max: 12, step: 1 }), u.at([...A, 'wake_session_max_rounds'])),
        flag('allow_tool_calls_on_wake', 'May use tools when awake', 'Commands and messages to others still ask you first, unless you allowed them in Settings.', true),
      ]),
    on && section('Also wakes when', 'On top of the times above. Each of these makes it livelier and uses the brain more.',
      flag('impulse_wake', 'An impulse strikes', null, true), flag('drive_wake', 'It longs for something', 'When curiosity, company or another drive gets strong.', true),
      flag('conflict_wake', 'Something is unresolved', null, true), flag('desire_wake', 'It wants to do something', null, true), flag('noise_wake', 'A stray thought sticks', null)),
    section('Pace', null,
      row('Gets restless after', 'Quiet for this long makes it want something to do.', minutes(['drives', 'restlessness_decay'], 3600, 60, { min: 1, max: 10080 }), u.at(['drives', 'restlessness_decay'])),
      row('Time between its own ideas', 'It leaves at least this much between two things it starts by itself.', minutes(['drives', 'initiative_cooldown'], 1800, 60, { min: 0, max: 10080 }), u.at(['drives', 'initiative_cooldown'])),
      row('Warms to someone after', 'Real exchanges until a person feels familiar.', slider(u.get(['drives', 'attachment_threshold'], 5), (v) => u.set(['drives', 'attachment_threshold'], v), { min: 1, max: 40, step: 1 }), u.at(['drives', 'attachment_threshold']))),
    section('Routines', null,
      row('May set up routines', 'Things it repeats on a schedule. Counts after a restart.', toggle(u.get(['automations', 'enabled'], true), (v) => u.set(['automations', 'enabled'], v), 'May set up routines'), u.at(['automations', 'enabled']))),
    h('p', { class: 'st-foot' }, 'What it may do on your computer and how much it may spend are in ', h('button', { type: 'button', class: 'st-link', onclick: () => s.openBrainSettings() }, 'Settings'), '.'),
  ].filter(Boolean) as Node[];
}

// ── Body and voice ──────────────────────────────────────────────────────────
const BEHAVIORS: Record<string, [string, string]> = {
  'look-at-user': ['Looks at you', 'Turns its head to you while you talk.'],
  'idle-breathe': ['Breathes', 'A slight movement when it stands still. For bodies without live motion.'],
  'anchor-to-surface': ['Stands on things', 'Keeps its feet on the floor or whatever it is on.'],
  'proximity-greet': ['Notices you coming', 'Greets you when you step up to it.'],
  'gesture-respond': ['Answers gestures', 'Waves back, and so on. Needs a headset with hands.'],
  'spatial-awareness': ['Knows its surroundings', 'Notices what moves and changes around it.'],
  'social-presence': ['Keeps you company', 'Greets, breaks a long silence, notices when you leave.'],
};
function body(s: Studio): Node[] {
  const f = s.file('body')!, b = use(s, f), info = s.info!;
  const chosen = s.currentModel(), own = chosen.startsWith('models/private/'), models = info.models;
  const options = [...models.map((m) => ({ value: m.path, label: `${m.name}${m.own ? ' · yours' : ''}` })), ...(chosen === 'default' || !models.some((m) => m.path === chosen) ? [{ value: chosen, label: chosen === 'default' ? 'Placeholder' : `${chosen} (missing)` }] : [])];
  const upload = h('input', { type: 'file', accept: '.glb,.fbx', hidden: true, onchange: () => { const file = upload.files?.[0]; if (file) void s.addModel(file); upload.value = ''; } });
  const pack = b.list(['behaviorPack']), all = [...new Set([...info.behaviors, ...pack])];
  const scale = b.get<number>(['scale'], 1);
  return [
    section('Look', null,
      row('Character', own ? 'Your own file. It stays on this computer.' : 'A rigged .glb or .fbx. Characters from Mixamo work as they are.', h('div', { class: 'st-pair' }, select(chosen, options, (v) => s.chooseModel(v)), button('Add yours', () => upload.click(), { icon: 'upload' }), upload), b.at(['model'])),
      row('Size', s.height ? `About ${s.height.toFixed(2)} m tall now.` : null, slider(scale, (v) => { b.set(['scale'], round(v)); s.preview(); }, { min: Math.min(0.2, scale), max: Math.max(2, scale), step: 0.01, show: (v) => v.toFixed(2), unit: '×' }), b.at(['scale'])),
      own ? h('p', { class: 'st-note' }, 'This character brings its own colors.') : [
        row('Color', 'For the parts of the model without a color of their own.', color(b.text(['look', 'color']) || '#8f7f75', (v) => { b.set(['look', 'color'], v); s.preview(); }), b.at(['look', 'color'])),
        row('Surface', null, slider(b.get(['look', 'roughness'], 0.7), (v) => { b.set(['look', 'roughness'], round(v)); s.preview(); }, { ...pct, low: 'shiny', high: 'matte' }), b.at(['look', 'roughness'])),
      ],
      row('Movement', 'Live motion makes every movement up as it goes. Clips play the animations in the model.', select(b.get(['motion', 'source'], 'clips'), [{ value: 'stream', label: 'Live motion' }, { value: 'clips', label: 'Clips' }], (v) => b.set(['motion', 'source'], v)), b.at(['motion', 'source']))),
    section('Voice', null,
      row('Sounds like', 'Counts from the next sentence, without saving.', s.voiceSlot(), {}),
      row('Speed', null, slider(b.get(['voice', 'speed'], 1), (v) => b.set(['voice', 'speed'], round(v) === 1 ? undefined : round(v)), { min: 0.5, max: 2, step: 0.05, show: (v) => v.toFixed(2), unit: '×' }), b.at(['voice', 'speed']))),
    section('Habits of the body', 'What it does without thinking about it.',
      all.map((id) => row(BEHAVIORS[id]?.[0] ?? nice(id), BEHAVIORS[id]?.[1] ?? 'From the behaviors folder.', toggle(pack.includes(id), (on) => b.setList(['behaviorPack'], on ? [...b.list(['behaviorPack']), id] : b.list(['behaviorPack']).filter((x) => x !== id)), BEHAVIORS[id]?.[0] ?? id), b.at(['behaviorPack', pack.indexOf(id)])))),
    section(s.mind === 'entity' ? 'What it knows about its body' : 'Instructions', s.mind === 'entity' ? 'It reads this with every message in the scene. The names in it are its tools, so keep those as they are.' : 'The model reads this before every message.',
      h('div', { data: { file: 'body', at: JSON.stringify(['binding', 'system']) } }, textArea(b.text(['binding', 'system']).replace(/\n$/, ''), (v) => b.set(['binding', 'system'], v ? `${v}\n` : ''), { rows: 8 }), h('div', { class: 'st-err', role: 'alert' }))),
  ];
}
function color(value: string, onInput: (v: string) => void): HTMLElement {
  const full = (v: string) => (v.length === 4 ? `#${[...v.slice(1)].map((x) => x + x).join('')}` : v);
  const well = h('input', { type: 'color', value: full(value), 'aria-label': 'Pick a color', oninput: () => { hex.value = well.value; onInput(well.value); } });
  const hex = h('input', { type: 'text', class: 'st-input mono', value, maxLength: 7, spellcheck: false, 'aria-label': 'Color code', oninput: () => { const v = hex.value.startsWith('#') ? hex.value : `#${hex.value}`; if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v)) { well.value = full(v); onInput(v); } } });
  return h('div', { class: 'st-color' }, well, hex);
}
