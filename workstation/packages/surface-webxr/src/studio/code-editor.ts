/** The code view: CodeMirror in the workstation's colors, with hints for the agent's own settings. */
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, type CompletionContext } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab, redo, undo } from '@codemirror/commands';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { yaml } from '@codemirror/lang-yaml';
import { HighlightStyle, bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language';
import { type Diagnostic, lintGutter, lintKeymap, setDiagnostics } from '@codemirror/lint';
import { unifiedMergeView } from '@codemirror/merge';
import { highlightSelectionMatches, openSearchPanel, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, Transaction } from '@codemirror/state';
import { EditorView, drawSelection, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, hoverTooltip, keymap, lineNumbers } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { type Key, keyAt, keysAt, pathAt } from './schema.js';

const theme = EditorView.theme({
  '&': { height: '100%', color: '#D5D9DE', backgroundColor: 'transparent', fontSize: '12.5px' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: '"JetBrains Mono", ui-monospace, monospace', lineHeight: '1.65', overscrollBehavior: 'contain' },
  '.cm-content': { padding: '10px 0 40vh', caretColor: '#fff' },
  '.cm-line': { padding: '0 18px 0 6px' },
  '.cm-gutters': { backgroundColor: 'transparent', color: '#4A4F57', border: 'none', paddingLeft: '6px' },
  '.cm-lineNumbers .cm-gutterElement': { minWidth: '30px', padding: '0 8px 0 4px' },
  '.cm-activeLine': { backgroundColor: 'rgba(255,255,255,.028)' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: '#A9AFB7' },
  '.cm-foldGutter .cm-gutterElement': { color: '#4A4F57', cursor: 'pointer', padding: '0 3px' },
  '.cm-foldGutter .cm-gutterElement:hover': { color: '#fff' },
  '.cm-foldPlaceholder': { background: '#1D2024', border: '1px solid #2A2D33', color: '#8E949C', padding: '0 6px', margin: '0 4px' },
  '.cm-cursor': { borderLeftColor: '#fff', borderLeftWidth: '1.5px' },
  '.cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': { background: 'rgba(255,255,255,.14)' },
  '.cm-selectionMatch': { backgroundColor: 'rgba(255,255,255,.08)' },
  '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': { backgroundColor: 'rgba(255,255,255,.14)', outline: 'none' },
  '.cm-searchMatch': { backgroundColor: 'rgba(232,163,61,.24)', borderRadius: '2px' },
  '.cm-searchMatch-selected': { backgroundColor: 'rgba(232,163,61,.5)' },
  '.cm-panels': { backgroundColor: '#141518', color: '#C3C7CC', borderColor: '#1E2024' },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid #1E2024' },
  '.cm-panel.cm-search': { padding: '8px 34px 8px 12px', fontFamily: 'Inter, system-ui, sans-serif', fontSize: '12px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' },
  '.cm-panel.cm-search br': { flexBasis: '100%', height: '0', content: '""' },
  '.cm-panel.cm-search label': { display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '11.5px', color: '#8E949C', margin: '0' },
  '.cm-panel.cm-search [name=close]': { color: '#8E949C', fontSize: '16px', right: '10px', top: '8px', cursor: 'pointer' },
  '.cm-textfield': { backgroundColor: '#0B0C0E', border: '1px solid #2A2D33', borderRadius: '5px', color: '#E3E6EA', height: '26px', padding: '0 8px', fontSize: '12px', margin: '0' },
  '.cm-button': { backgroundImage: 'none', backgroundColor: '#16181B', border: '1px solid #2A2D33', borderRadius: '5px', color: '#E3E6EA', height: '26px', padding: '0 9px', fontSize: '11.5px', margin: '0', cursor: 'pointer' },
  '.cm-button:hover': { backgroundColor: '#1D2024' },
  '.cm-tooltip': { backgroundColor: '#141518', border: '1px solid #2A2D33', borderRadius: '7px', color: '#D5D9DE', boxShadow: '0 14px 40px rgba(0,0,0,.55)', overflow: 'hidden' },
  '.cm-tooltip-hover .cm-hint': { padding: '8px 11px', maxWidth: '340px', font: '12px/1.5 Inter, system-ui, sans-serif' },
  '.cm-hint b': { display: 'block', color: '#fff', fontWeight: '600', marginBottom: '2px', fontFamily: '"JetBrains Mono", monospace', fontSize: '11.5px' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': { fontFamily: '"JetBrains Mono", monospace', fontSize: '12px', maxHeight: '260px' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { padding: '4px 10px', lineHeight: '1.5' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { background: '#24272C', color: '#fff' },
  '.cm-completionInfo': { padding: '8px 11px', maxWidth: '280px', font: '12px/1.5 Inter, system-ui, sans-serif', color: '#A9AFB7' },
  '.cm-completionDetail': { color: '#868C95', fontStyle: 'normal', marginLeft: '12px' },
  '.cm-diagnostic': { padding: '7px 11px', font: '12px/1.5 Inter, system-ui, sans-serif', borderLeft: 'none' },
  '.cm-diagnostic-error': { color: '#F6A19C' }, '.cm-diagnostic-warning': { color: '#EDBE7A' },
  '.cm-gutter-lint': { width: '14px' }, '.cm-gutter-lint .cm-gutterElement': { padding: '0 2px' },
  '.cm-changedLine, &.cm-merge-b .cm-changedLine': { backgroundColor: 'rgba(120,200,150,.10) !important' },
  '.cm-changedText, &.cm-merge-b .cm-changedText': { background: 'rgba(120,200,150,.24) !important' },
  '.cm-deletedChunk': { backgroundColor: 'rgba(240,113,107,.09)', padding: '0 6px' },
  '.cm-deletedChunk .cm-deletedText': { background: 'rgba(240,113,107,.24)' },
  '.cm-insertedLine, .cm-deletedLine, .cm-deletedLine del': { textDecoration: 'none' },
  '.cm-changeGutter': { width: '3px', paddingLeft: '1px' }, '.cm-changedLineGutter': { background: '#6FBF8F' }, '.cm-deletedLineGutter': { background: '#F0716B' },
  '.cm-collapsedLines': { background: '#111214', color: '#868C95', padding: '4px 12px', font: '11.5px Inter, sans-serif' },
}, { dark: true });

const colors = syntaxHighlighting(HighlightStyle.define([
  { tag: [t.propertyName, t.definition(t.propertyName)], color: '#F0F2F4', fontWeight: '500' },
  { tag: [t.string, t.special(t.string), t.content], color: '#A8C5B2' },
  { tag: [t.number, t.bool, t.null, t.atom], color: '#E2B879' },
  { tag: [t.keyword, t.operator], color: '#B9A6D3' },
  { tag: [t.comment, t.lineComment, t.meta], color: '#6B717A', fontStyle: 'italic' },
  { tag: [t.punctuation, t.separator, t.bracket, t.processingInstruction], color: '#767C85' },
  { tag: t.heading, color: '#fff', fontWeight: '650' }, { tag: t.strong, color: '#fff', fontWeight: '650' }, { tag: t.emphasis, fontStyle: 'italic' },
  { tag: [t.link, t.url], color: '#9FB8D6' }, { tag: t.monospace, color: '#E2B879' }, { tag: t.quote, color: '#A9AFB7' },
]));

export interface CodeEditorOptions {
  parent: HTMLElement;
  text: string;
  language: 'yaml' | 'markdown' | 'json';
  editable: boolean;
  schema?: Record<string, Key> | null;
  /** Show what is different from this text. */
  compare?: string | null;
  wrap: boolean;
  onChange?: (text: string) => void;
  onSave?: () => void;
  onCursor?: (line: number, column: number) => void;
}

export class CodeEditor {
  readonly view: EditorView;
  private wrapping = new Compartment();
  private quiet = false;

  constructor(private o: CodeEditorOptions) {
    const schema = o.schema;
    const language = o.language === 'yaml' ? yaml() : o.language === 'json' ? json() : markdown();
    this.view = new EditorView({
      parent: o.parent,
      state: EditorState.create({
        doc: o.text,
        extensions: [
          keymap.of([{ key: 'Mod-s', preventDefault: true, run: () => { o.onSave?.(); return true; } }]),
          lineNumbers(), highlightActiveLineGutter(), highlightSpecialChars(), history(), foldGutter({ openText: '⌄', closedText: '›' }), drawSelection(),
          EditorState.allowMultipleSelections.of(true), indentUnit.of('  '), EditorState.tabSize.of(2), indentOnInput(), bracketMatching(), closeBrackets(),
          highlightActiveLine(), highlightSelectionMatches(), search({ top: true }), language, theme, colors, lintGutter(),
          this.wrapping.of(o.wrap ? EditorView.lineWrapping : []),
          EditorState.readOnly.of(!o.editable), EditorView.editable.of(o.editable),
          EditorView.contentAttributes.of({ 'aria-label': 'File contents', spellcheck: 'false', ...(o.editable ? {} : { tabindex: '0' }) }),
          autocompletion({ override: schema ? [(c) => complete(c, schema)] : [], icons: false }),
          ...(schema ? [hoverTooltip((view, pos) => hint(view, pos, schema))] : []),
          ...(o.compare != null ? [unifiedMergeView({ original: o.compare, mergeControls: false, gutter: true, collapseUnchanged: { margin: 3, minSize: 6 } })] : []),
          keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, ...lintKeymap, indentWithTab]),
          EditorView.updateListener.of((u) => {
            if (u.docChanged && !this.quiet) o.onChange?.(u.state.doc.toString());
            if (u.selectionSet || u.docChanged) this.tellCursor();
          }),
        ],
      }),
    });
    this.tellCursor();
  }

  private tellCursor(): void {
    const state = this.view?.state;
    if (!state) return;
    const at = state.selection.main.head, line = state.doc.lineAt(at);
    this.o.onCursor?.(line.number, at - line.from + 1);
  }

  get text(): string { return this.view.state.doc.toString(); }

  /** Take on a text that changed elsewhere, touching only the part that differs so the cursor stays. */
  setText(text: string, undoable = true): void {
    const now = this.text;
    if (now === text) return;
    let a = 0;
    while (a < now.length && a < text.length && now[a] === text[a]) a++;
    let b = 0;
    while (b < now.length - a && b < text.length - a && now[now.length - 1 - b] === text[text.length - 1 - b]) b++;
    this.quiet = true;
    this.view.dispatch({ changes: { from: a, to: now.length - b, insert: text.slice(a, text.length - b) }, annotations: undoable ? [] : [Transaction.addToHistory.of(false)] });
    this.quiet = false;
  }

  mark(problems: Array<{ line: number; message: string; severity: 'error' | 'warning' }>): void {
    const doc = this.view.state.doc;
    const found: Diagnostic[] = problems.map((p) => {
      const line = doc.line(Math.min(Math.max(1, p.line), doc.lines)), lead = line.text.search(/\S|$/);
      return { from: line.from + Math.min(lead, line.length), to: line.to, message: p.message, severity: p.severity };
    });
    this.view.dispatch(setDiagnostics(this.view.state, found));
  }

  goto(line: number): void {
    const doc = this.view.state.doc, at = doc.line(Math.min(Math.max(1, line), doc.lines));
    this.view.dispatch({ selection: { anchor: at.from + at.text.search(/\S|$/) }, effects: EditorView.scrollIntoView(at.from, { y: 'center' }) });
    this.view.focus();
  }

  wrap(on: boolean): void { this.view.dispatch({ effects: this.wrapping.reconfigure(on ? EditorView.lineWrapping : []) }); }
  undo(): void { undo(this.view); this.view.focus(); }
  redo(): void { redo(this.view); this.view.focus(); }
  find(): void { openSearchPanel(this.view); }
  focus(): void { this.view.focus(); }
  destroy(): void { this.view.destroy(); }
}

function linesUpTo(state: EditorState, line: number): string[] {
  return Array.from({ length: line }, (_, i) => state.doc.line(i + 1).text);
}

function complete(c: CompletionContext, schema: Record<string, Key>) {
  const line = c.state.doc.lineAt(c.pos), before = line.text.slice(0, c.pos - line.from);
  const lines = linesUpTo(c.state, line.number);
  const value = /^(\s*)([\w.-]+):\s+([\w.-]*)$/.exec(before);
  if (value) {
    const key = keyAt(schema, [...pathAt(lines, line.number - 1, value[1].length), value[2]]);
    return key?.values ? { from: c.pos - value[3].length, options: key.values.map((v) => ({ label: v })), validFor: /^[\w.-]*$/ } : null;
  }
  const m = /^(\s*)([\w.-]*)$/.exec(before);
  if (!m || (!m[2] && !c.explicit)) return null;
  const path = pathAt(lines, line.number - 1, m[1].length), keys = keysAt(schema, path);
  if (!keys) return null;
  // What is already there cannot be there twice.
  const taken = new Set<string>(), all = c.state.doc.toString().split('\n');
  all.forEach((l, i) => { const k = /^(\s*)([\w.-]+):/.exec(l); if (k && k[1].length === m[1].length && i !== line.number - 1 && pathAt(all, i).join('/') === path.join('/')) taken.add(k[2]); });
  const pad = `\n${m[1]}  `;
  return {
    from: c.pos - m[2].length, validFor: /^[\w.-]*$/,
    options: Object.entries(keys).filter(([k]) => !taken.has(k)).map(([label, key]) => ({
      label, info: key.about, detail: key.keys ? 'group' : undefined,
      apply: key.keys ? `${label}:${pad}` : `${label}: ${(key.insert ?? '').replace(/\n {2}/g, pad)}`.replace(/: \n/, ':\n'),
    })),
  };
}

function hint(view: EditorView, pos: number, schema: Record<string, Key>) {
  const line = view.state.doc.lineAt(pos), m = /^(\s*)([\w.-]+):/.exec(line.text);
  if (!m || pos > line.from + m[0].length) return null;
  const key = keyAt(schema, [...pathAt(linesUpTo(view.state, line.number), line.number - 1), m[2]]);
  if (!key) return null;
  return {
    pos: line.from + m[1].length, end: line.from + m[0].length - 1, above: true,
    create: () => {
      const dom = document.createElement('div');
      dom.className = 'cm-hint';
      const name = document.createElement('b'), about = document.createElement('span');
      name.textContent = m[2]; about.textContent = key.about;
      dom.append(name, about);
      return { dom };
    },
  };
}
