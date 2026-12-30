#!/usr/bin/env node
// specter live: work in the editor while it is open. Made for coding agents; see docs/live.md.
// No dependencies and no build step, so it starts fast and works from any folder.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url)), WS = resolve(HERE, '..'), ROOT = resolve(WS, '..');
const LIVE = join(WS, '.runtime', 'live');

const HELP = `specter live: change the open editor from the command line, without touching the user's view

LOOK
  state                              scene, agent, what the user is looking at and pointing at
  find [words] [near=X within=3 kind=furniture limit=20 --visible]
  at [center | pointer | <id> | x,y,z]   what is there, and what it is made of
  get <target>                       everything about one thing
  shot [file.jpg] [of=<target>] [from=user|agent|top|front|left|back|right|x,y,z] [zoom=1 width=1280 fov=55] [--marks]
                                     a picture; the user's camera does not move. --marks writes ids on it

CHANGE (the scene updates at once, is saved, and can be undone)
  set <target> key=value ...         at= on= x= y= z= move=dx,dy,dz raise= --  turn= rotation= face=  --  scale= grow=
                                     color= tint= texture=<file> repeat= roughness= metalness= opacity= emissive= visible= name= seat=
  set material:<name> color=...      everything made of it      set light:<name> color= intensity= range= position=
  set env exposure= background= sky=top,horizon,ground fog= fogNear= fogFar= reflections=
  add <kind> [at=... size=w,h,d color=... name=...]
                                     box sphere cylinder cone capsule torus plane text image model light spot sun group
                                     add model url=C:\\chair.glb height=0.9     add text "Open late" size=0.3 face=user
  dup <target> [count=3 move=1,0,0]  rm <target>   reset <target> | reset --all
  undo [n]   redo [n]   history   edits
  batch <file | ->                   one command per line, all or nothing, one undo step

THE AGENT IN THE SCENE
  agent go|run <target>   sit [target]   stand   stop   look <target|left>   touch <target>   sees
  agent do "A person waves with their right hand." seconds=4      agent say "hello"      agent place at=... turn=...

THE APP
  ui                                 every control you can see, with refs
  ui click <ref or label>   ui type <ref> <text> [--enter]   ui tab store   ui run <command>   ui show|hide <panel>   ui size left=300 dock=400
  css get | set <css|file|-> | add <css> | clear       restyle the interface, kept
  camera get | set position= target= fov= | focus <target> | follow [off]      only when the user asks
  env [list | <scene>]   play start|pause|resume|stop
  voice [list <words> | set <id>]   brain   api <GET|PUT|POST|DELETE> <path> [json]
  events [--follow] [for=60]         what happens: edits, what the agent says and does, errors

CODE
  eval <js | -> [--file=x.js]        run in the page: THREE scene camera avatar living env ui live() onFrame() log()
  mod add <name> <file.js> | list | show <name> | rm <name>      runs now and at every start
  rebuild [--reload]                 build changes to the app's source; styles apply without a reload

  guide                              how to use this well (read it once)      teach   add it to Claude Code and Codex
Targets: an id or name, agent, env, camera, last, pointer, center, light:<name>, material:<name>, mesh:<n>
Flags: --all (every match) --nearest (to where the user looks) --as=<you> --page=<id> --seconds=60 --wait
Answers are JSON. Exit code 0 done, 1 refused (see error and hint), 2 bad usage, 3 the editor is not open.`;

const die = (code, error, hint) => { console.log(show({ ok: false, error, hint })); process.exit(code); };
// Compact, readable JSON: short lists of numbers stay on one line.
function show(v) {
  return JSON.stringify(v, null, 1).replace(/\[\s+(-?[\d.e-]+(?:,\s+-?[\d.e-]+)*)\s+\]/g, (_, n) => `[${n.replace(/\s+/g, ' ')}]`);
}
const stdin = () => readFileSync(0, 'utf8');
const dotenv = (() => { const out = {}; try { for (const l of readFileSync(join(WS, '.env'), 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*([A-Z_]+)\s*=\s*"?([^"]*)"?\s*$/); if (m) out[m[1]] = m[2]; } } catch { /* defaults */ } return out; })();
const URL_BASE = (process.env.SPECTER_URL ?? `http://127.0.0.1:${process.env.WORKSTATION_PORT ?? dotenv.WORKSTATION_PORT ?? 3000}`).replace(/\/$/, '');
const token = () => { try { return readFileSync(join(LIVE, 'token'), 'utf8').trim(); } catch { return die(3, 'Specter has not been started since this was added.', 'Run: specter'); } };

async function http(method, path, payload, raw = false) {
  let res;
  try { res = await fetch(URL_BASE + path, { method, headers: { 'x-live-token': token(), ...(payload && !raw ? { 'Content-Type': 'application/json' } : {}) }, body: payload == null ? undefined : raw ? payload : JSON.stringify(payload) }); }
  catch (e) { return die(3, `Specter is not running at ${URL_BASE}.`, e?.cause?.code === 'ECONNREFUSED' ? 'Run: specter' : String(e?.cause?.message ?? e.message)); }
  const text = await res.text();
  try { return { status: res.status, ...JSON.parse(text) }; } catch { return { status: res.status, ok: res.ok, text: text.slice(0, 2000) }; }
}

/** key=value pairs, --flags and the rest. */
function parse(argv, words = false) {
  const args = [], props = {}, flags = {};
  let plain = false;
  for (const a of argv) {
    if (plain) { args.push(a); continue; }
    if (a === '--') { plain = true; continue; }
    const f = a.match(/^--([a-zA-Z][\w-]*)(?:=(.*))?$/s);
    if (f) { flags[f[1]] = f[2] ?? true; continue; }
    const kv = !words && a.match(/^([a-zA-Z]\w*)=(.*)$/s);
    if (kv) props[kv[1]] = /^-?[\d.]+(\s*,\s*-?[\d.]+)+$/.test(kv[2]) ? kv[2].replace(/\s+/g, '') : kv[2];
    else args.push(a);
  }
  return { args, props, flags };
}
const isWords = (argv) => argv[0] === 'eval' || argv[0] === 'css' || (argv[0] === 'agent' && argv[1] === 'say') || (argv[0] === 'ui' && ['type', 'notify', 'click'].includes(argv[1]));

/** Files on this PC go up to the editor; web addresses stay as they are. */
async function upload(v) {
  if (typeof v !== 'string' || /^(https?:|data:|\/live-assets\/|original$)/.test(v)) return v;
  const file = isAbsolute(v) ? v : resolve(v.replace(/^~(?=[\\/])/, homedir()));
  if (!existsSync(file)) return die(1, `There is no file ${file}.`);
  const r = await http('PUT', `/api/live/assets?name=${encodeURIComponent(basename(file))}`, readFileSync(file), true);
  if (!r.ok) die(1, r.error, r.hint);
  return r.url;
}
const textOf = (v) => (v === '-' ? stdin() : v && v.length < 400 && !/[{};\n]/.test(v) && existsSync(v) ? readFileSync(v, 'utf8') : v);

/** Turn one typed command into what the page expects. */
async function command(argv) {
  const { args, props, flags } = parse(argv.slice(1), isWords(argv)), op = argv[0];
  for (const k of ['url', 'texture']) if (k in props) props[k] = await upload(props[k]);
  if (op === 'eval') { props.code = flags.file ? readFileSync(flags.file, 'utf8') : args[0] === '-' ? stdin() : args.join(' '); args.length = 0; delete flags.file; }
  if (op === 'css' && args.length > 1) { props.text = args.length === 2 ? textOf(args[1]) : args.slice(1).join(' '); args.length = 1; }
  if (op === 'mod' && args[0] === 'add') { if (!args[2]) die(2, 'Give the code: mod add <name> <file.js>, or - for standard input.'); props.code = args[2] === '-' ? stdin() : readFileSync(args[2], 'utf8'); args.length = 2; }
  return { op, args, props, flags };
}
/** Words as a shell would split them, for batch lines. */
const split = (line) => [...line.matchAll(/(?:[^\s"']+|"((?:\\.|[^"\\])*)"|'([^']*)')+/g)].map((m) => m[0].replace(/"((?:\\.|[^"\\])*)"|'([^']*)'/g, (_, d, s) => (d != null ? d.replace(/\\(["\\])/g, '$1') : s)));

const env = process.env;
const whoami = () => env.SPECTER_LIVE_AS ?? (env.CLAUDECODE ? 'Claude' : Object.keys(env).some((k) => k.startsWith('CODEX_') && k !== 'CODEX_HOME') ? 'Codex' : '');

async function ask(cmd, common) {
  const until = Date.now() + (common.wait ? 60000 : 0);
  for (;;) {
    const r = await http('POST', '/api/live', { ...cmd, by: common.as ?? whoami(), page: common.page, seconds: common.seconds ?? (cmd.op === 'agent' ? 120 : undefined) });
    if (r.closed && r.status === 503 && Date.now() < until) { await new Promise((ok) => setTimeout(ok, 700)); continue; }
    delete r.status;
    return r;
  }
}
function finish(r) {
  if (r.closed) { delete r.closed; console.log(show(r)); process.exitCode = 3; return; }
  console.log(show(r));
  process.exitCode = r.ok === false ? 1 : 0;
}

async function main() {
  let argv = process.argv.slice(2);
  if (argv[0]?.toLowerCase() === 'live') argv = argv.slice(1);
  const common = {};
  argv = argv.filter((a) => { const m = a.match(/^--(as|page|seconds|wait)(?:=(.*))?$/); if (m) common[m[1]] = m[2] ?? true; return !m; });
  const op = argv[0];
  if (!op || ['help', '--help', '-h', '/?'].includes(op)) return console.log(HELP);
  if (op === 'guide') return console.log(readFileSync(join(ROOT, 'docs', 'live.md'), 'utf8'));
  if (op === 'teach') return teach();
  if (op === 'pages') return finish(await ask({ op }, common));

  if (op === 'shot') {
    const { args, props, flags } = parse(argv.slice(1));
    const file = args[0] ? resolve(args[0]) : join(ROOT, '.runtime', 'shots', `${new Date().toISOString().replace(/[:.]/g, '-')}.jpg`);
    const r = await ask({ op, args: [], props, flags: { ...flags, png: /\.png$/i.test(file) } }, common);
    if (r.ok) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, Buffer.from(r.image.split(',')[1], 'base64')); delete r.image; Object.assign(r, { file, open: 'Look at this file to see the picture.' }); }
    return finish(r);
  }
  if (op === 'batch') {
    const { args, props } = parse(argv.slice(1));
    if (!args[0]) die(2, 'Give a file with one command per line, or - for standard input.');
    const text = args[0] === '-' ? stdin() : readFileSync(args[0], 'utf8');
    const lines = text.trim().startsWith('[') ? JSON.parse(text).map((c) => (Array.isArray(c) ? c.map(String) : split(String(c)))) : text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map(split);
    const commands = [];
    for (const l of lines) commands.push(await command(l[0] === 'specter' ? l.slice(2) : l[0] === 'live' ? l.slice(1) : l));
    const r = await http('POST', '/api/live', { op, args: [], props: { commands, ...props }, flags: {}, by: common.as ?? whoami(), page: common.page, seconds: common.seconds ?? 180 });
    delete r.status;
    return finish(r);
  }
  if (op === 'events') {
    const { props, flags } = parse(argv.slice(1));
    const stop = Date.now() + 1000 * Number(props.for ?? (flags.follow ? 3600 : 0));
    let after = props.after != null ? Number(props.after) : flags.follow || props.for ? undefined : 0;
    do {
      const wait = Math.max(0, Math.min(50, (stop - Date.now()) / 1000));
      const r = await http('GET', `/api/live/events?${new URLSearchParams({ ...(after != null ? { after } : {}), wait: String(wait) })}`);
      if (!r.ok) return finish(r);
      for (const e of r.events) if (!props.kind || e.kind === props.kind) console.log(JSON.stringify(e));
      after = r.next;
    } while (Date.now() < stop);
    return;
  }
  if (op === 'api') {
    const [method, path, ...rest] = argv.slice(1);
    if (!path?.startsWith('/api/')) die(2, 'api GET /api/brain, or api PUT /api/... <json or ->');
    const text = rest.join(' '), r = await http(method.toUpperCase(), path, text ? JSON.parse(text === '-' ? stdin() : text) : undefined);
    if (method.toUpperCase() !== 'GET') await ask({ op: 'refresh' }, common);
    const { status, ...out } = r;
    return finish({ ok: status < 400, ...out });
  }
  if (op === 'voice') {
    const { args, props } = parse(argv.slice(1)), slug = (await ask({ op: 'state' }, common)).agent?.slug;
    if (!slug) die(3, 'No agent is open in the editor.');
    if (!args.length) return finish(await http('GET', `/api/shells/${slug}/voice`));
    const provider = props.provider ?? ((await http('GET', '/api/voices/key')).cartesia?.configured ? 'cartesia' : 'edge');
    if (args[0] === 'list') return finish(await http('GET', `/api/voices?${new URLSearchParams({ provider, q: args.slice(1).join(' ') })}`));
    if (args[0] !== 'set' || !args[1]) die(2, 'voice | voice list <words> | voice set <id> [provider=edge|cartesia]');
    const v = (await http('GET', `/api/voices?${new URLSearchParams({ provider, q: args[1] })}`)).voices?.find((x) => x.id === args[1]);
    if (!v) die(1, `No ${provider} voice has the id ${args[1]}.`, 'Find one with: voice list <words>');
    const r = await http('PUT', `/api/shells/${slug}/voice`, { provider, voice: v.id, name: v.name, language: v.language });
    await ask({ op: 'refresh' }, common);
    return finish({ ok: !r.error, ...r });
  }
  if (op === 'brain') return finish(await http('GET', '/api/brain'));
  if (op === 'rebuild') return rebuild(parse(argv.slice(1)).flags, common);

  finish(await ask(await command(argv), common));
}

/** Build the app's own source and bring it into the open window as gently as possible. */
async function rebuild(flags, common) {
  const dir = join(WS, 'packages', 'surface-webxr'), dist = join(dir, 'dist');
  const print = () => Object.fromEntries(['app.js', 'index.html', ...['base.css', 'workstation.css'].map((f) => `css/${f}`)].map((f) => { try { return [f, createHash('sha1').update(readFileSync(join(dist, f))).digest('hex')]; } catch { return [f, '']; } }));
  const before = print();
  const b = spawnSync(process.execPath, ['build.js'], { cwd: dir, encoding: 'utf8' });
  if (b.status !== 0) die(1, 'The build failed. The open window is unchanged.', `${b.stdout}${b.stderr}`.trim().slice(-3000));
  const now = print(), changed = Object.keys(now).filter((f) => now[f] !== before[f]);
  const styles = changed.some((f) => f.startsWith('css/')), code = changed.some((f) => !f.startsWith('css/'));
  if (styles) { const r = await ask({ op: 'restyle' }, common); if (!r.ok) return finish(r); }
  if (flags.reload) { // also when an earlier rebuild already built it
    const open = async () => ((await http('POST', '/api/live', { op: 'pages' })).pages ?? []).map((p) => p.id), old = await open();
    const r = await ask({ op: 'reload' }, common);
    if (!r.ok) return finish(r);
    // Wait for a new page, not for the old one that is on its way out.
    let fresh, s;
    for (let i = 0; i < 180 && !fresh; i++) { await new Promise((ok) => setTimeout(ok, 500)); fresh = (await open()).find((id) => !old.includes(id)); }
    for (let i = 0; i < 3 && !s?.ok; i++) s = await ask({ op: 'state' }, { ...common, page: undefined, wait: true });
    return finish(s.ok ? { ok: true, built: changed, reloaded: true, note: 'The camera, the edits and the conversation are kept.' } : { ...s, reloaded: true, hint: 'The page is reloading but does not answer yet. Try: specter live state --wait' });
  }
  finish({ ok: true, built: changed, applied: styles ? 'styles' : undefined, note: code ? 'Code changed. It takes effect when the page reloads: ask the user, then run rebuild --reload (a few seconds; the camera and edits are kept). Changes under packages/gateway or specter/ need: specter restart' : changed.length ? undefined : 'Nothing changed since the last build.' });
}

function teach() {
  const text = readFileSync(join(ROOT, '.agents', 'skills', 'specter-live', 'SKILL.md'), 'utf8'), done = [];
  for (const base of [join(homedir(), '.claude', 'skills'), join(homedir(), '.agents', 'skills')]) {
    const dir = join(base, 'specter-live');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'SKILL.md'), text);
    done.push(join(dir, 'SKILL.md'));
  }
  console.log(show({ ok: true, written: done, note: 'Claude Code and Codex can now use specter live from any folder. Start a new session in each.' }));
}

main().catch((e) => die(1, String(e?.message ?? e)));
