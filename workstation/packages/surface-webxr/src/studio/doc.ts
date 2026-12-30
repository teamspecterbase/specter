/**
 * One file of an agent while it is open in the editor. The forms and the code editor are two views
 * of the same text: a form changes one value in it and leaves the rest, comments included, alone.
 */
import { type Document, LineCounter, Scalar, isCollection, isMap, isNode, isScalar, isSeq, parseDocument } from 'yaml';

export type Path = Array<string | number>;
export interface Trouble { message: string; line: number | null; at: Path | null }
export interface FileInfo {
  id: string; label: string; about: string; group: string; language: 'yaml' | 'markdown' | 'json';
  editable: boolean; edited: boolean; hasOriginal: boolean; size: number; changedAt: number;
}

export class FileDoc {
  text = '';
  saved = '';
  version = '';
  loaded = false;
  /** What the service said about it last: a mistake with its place, and things that are only odd. */
  trouble: Trouble | null = null;
  notes: string[] = [];
  private parsed: Document | null = null;
  private lines = new LineCounter();
  private parsedFrom: string | null = null;

  constructor(public info: FileInfo) {}

  get dirty(): boolean { return this.loaded && this.text !== this.saved; }

  load(text: string, version: string): void {
    this.text = this.saved = text;
    this.version = version;
    this.loaded = true;
    this.trouble = null;
    this.notes = [];
  }

  private doc(): Document {
    if (this.parsedFrom !== this.text || !this.parsed) {
      this.lines = new LineCounter();
      this.parsed = parseDocument(this.text, { lineCounter: this.lines, prettyErrors: false });
      this.parsedFrom = this.text;
    }
    return this.parsed;
  }

  /** The first thing that keeps this from being YAML at all. The forms cannot work until it is gone. */
  syntax(): Trouble | null {
    if (this.info.language !== 'yaml') return null;
    const doc = this.doc(), e = doc.errors[0];
    if (e) return { message: say(e.code, e.message), line: this.lines.linePos(e.pos[0]).line, at: null };
    return doc.contents && !isMap(doc.contents) ? { message: 'The file has to be a list of settings, such as name: Rook', line: 1, at: null } : null;
  }

  get<T = unknown>(path: Path): T | undefined {
    const value = this.doc().getIn(path, true);
    if (value === undefined) return undefined;
    return (isNode(value) ? value.toJS(this.doc()) : value) as T;
  }

  /** Change one value, or take it out with `undefined`. The text around it stays as it is. */
  set(path: Path, value: unknown): void {
    const doc = this.doc();
    if (this.syntax()) return;
    if (value === undefined) {
      if (doc.hasIn(path)) doc.deleteIn(path);
      // Nothing left inside: take the empty heading out too.
      for (let up = path.slice(0, -1); up.length; up = up.slice(0, -1)) {
        const parent = doc.getIn(up, true);
        if (isCollection(parent) && parent.items.length === 0 && typeof path.at(-1) !== 'number') doc.deleteIn(up); else break;
      }
    } else {
      const now = doc.getIn(path, true);
      if (isScalar(now) && !isObject(value)) {
        const scalar = now as Scalar;
        if (typeof value === 'string') scalar.type = styleFor(value, scalar.type);
        else { scalar.type = undefined; delete (scalar as any).source; delete (scalar as any).format; delete (scalar as any).minFractionDigits; }
        scalar.value = value;
      } else {
        for (let i = 1; i < path.length; i++) {
          const up = doc.getIn(path.slice(0, i), true);
          if (up !== undefined && !isCollection(up)) doc.setIn(path.slice(0, i), doc.createNode(typeof path[i] === 'number' ? [] : {}));
        }
        const node = doc.createNode(value);
        style(node);
        doc.setIn(path, node);
      }
    }
    this.text = doc.toString({ lineWidth: 0 });
    this.parsedFrom = this.text; // the tree is already this text
    this.lines = new LineCounter();
    this.parsed = parseDocument(this.text, { lineCounter: this.lines, prettyErrors: false });
  }

  /** A list, changed line by line so that comments on the lines that stay are kept. */
  setList(path: Path, items: string[]): void {
    const doc = this.doc(), seq = doc.getIn(path, true);
    if (!isSeq(seq) || !items.length) return this.set(path, items);
    const before = seq.items.map((n) => String(isScalar(n) ? n.value : n));
    if (items.length === before.length) {
      const changed = items.flatMap((item, i) => (item === before[i] ? [] : [i]));
      if (!changed.length) return;
      if (changed.length === 1) return this.set([...path, changed[0]], items[changed[0]]);
    }
    const pool = [...seq.items];
    seq.items = items.map((item) => {
      const i = pool.findIndex((n) => String(isScalar(n) ? n.value : n) === item);
      if (i >= 0) return pool.splice(i, 1)[0];
      const node = doc.createNode(item);
      style(node);
      return node;
    });
    this.settle();
  }

  private settle(): void {
    this.text = this.parsed!.toString({ lineWidth: 0 });
    this.parsedFrom = null;
  }

  /** The line a setting is on, or that of the closest thing around it. */
  lineOf(path: Path): number {
    const doc = this.doc();
    for (let p = path; p.length; p = p.slice(0, -1)) {
      const parent = p.length > 1 ? doc.getIn(p.slice(0, -1), true) : doc.contents;
      if (isMap(parent)) {
        const pair = parent.items.find((x) => String(isScalar(x.key) ? x.key.value : x.key) === String(p.at(-1)));
        const range = pair && isNode(pair.key) ? pair.key.range : null;
        if (range) return this.lines.linePos(range[0]).line;
      } else if (isSeq(parent)) {
        const node = parent.items[Number(p.at(-1))];
        if (isNode(node) && node.range) return this.lines.linePos(node.range[0]).line;
      }
    }
    return 1;
  }
}

/** What the YAML parser found, in words for people who do not write YAML every day. */
function say(code: string, message: string): string {
  switch (code) {
    case 'MISSING_CHAR': return /quote/.test(message) ? 'A quote is opened here but never closed' : message.replace(/\.$/, '');
    case 'BAD_INDENT': case 'TAB_AS_INDENT': return 'This line starts at the wrong place. Settings that belong together line up, with spaces and not tabs';
    case 'DUPLICATE_KEY': return 'This setting is there twice. Only one can count';
    case 'MULTILINE_IMPLICIT_KEY': case 'BLOCK_AS_IMPLICIT_KEY': return 'There is a colon in here that reads as a setting. Put the text in quotes';
    case 'BAD_SCALAR_START': case 'UNEXPECTED_TOKEN': return 'Something here does not belong. Text with special signs needs quotes';
    default: return message.replace(/\.$/, '');
  }
}

const isObject = (v: unknown): boolean => typeof v === 'object' && v !== null;

/**
 * The agent's service reads YAML 1.1, where a bare no, on or 1:30 is not text. Quotes make it text
 * for everyone, and long text with its own lines reads best as a block.
 */
function styleFor(value: string, now?: Scalar.Type | null): Scalar.Type {
  if (value.includes('\n')) return /^\s|\t/.test(value) ? 'QUOTE_DOUBLE' : 'BLOCK_LITERAL';
  return now === 'QUOTE_SINGLE' ? 'QUOTE_SINGLE' : now === 'PLAIN' && /^[A-Za-z][\w ./-]*$/.test(value) && !/^(y|n|yes|no|on|off|true|false|null)$/i.test(value) ? 'PLAIN' : 'QUOTE_DOUBLE';
}

function style(node: unknown): void {
  if (isScalar(node)) { if (typeof node.value === 'string') node.type = styleFor(node.value); }
  else if (isMap(node)) for (const pair of node.items) style(pair.value);
  else if (isSeq(node)) for (const item of node.items) style(item);
}

export const samePath = (a: Path | null | undefined, b: Path | null | undefined): boolean => Boolean(a && b && a.length === b.length && a.every((x, i) => String(x) === String(b[i])));

/** How two texts differ, in lines, for the note on the save bar. */
export function changedLines(a: string, b: string): number {
  const count = (t: string) => { const m = new Map<string, number>(); for (const l of t.split('\n')) m.set(l, (m.get(l) ?? 0) + 1); return m; };
  const x = count(a), y = count(b);
  let gone = 0, fresh = 0;
  for (const [l, n] of x) gone += Math.max(0, n - (y.get(l) ?? 0));
  for (const [l, n] of y) fresh += Math.max(0, n - (x.get(l) ?? 0));
  return Math.max(gone, fresh);
}
