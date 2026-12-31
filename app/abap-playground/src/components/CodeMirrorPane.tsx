import { useEffect, useMemo, useRef, useState } from 'react';
import { EditorState, RangeSet, StateEffect, StateField } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  GutterMarker,
  gutter,
  hoverTooltip,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  showTooltip,
  type Tooltip,
} from '@codemirror/view';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from '@codemirror/commands';
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
  snippetCompletion,
  startCompletion,
  type CompletionContext,
} from '@codemirror/autocomplete';
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  foldService,
} from '@codemirror/language';
import { linter, lintGutter, type Diagnostic as CmDiagnostic } from '@codemirror/lint';
import { searchKeymap, selectNextOccurrence } from '@codemirror/search';
import { computeAbapCdsFoldRange } from '../lib/ide-helpers';
import { wasmClient } from '../lib/wasm-client';
import { usePlaygroundStore } from '../store/usePlaygroundStore';
import type { CloudDiagnostic, SignatureHelp } from '../types/playground';

const setHighlightEffect = StateEffect.define<DecorationSet>();
const setBreakpointsEffect = StateEffect.define<RangeSet<GutterMarker>>();
const setDebugLineEffect = StateEffect.define<number | null>();
const setSignatureTooltipEffect = StateEffect.define<Tooltip | null>();

const markCache = new Map<string, Decoration>();
function markForKind(kind: string): Decoration {
  let m = markCache.get(kind);
  if (!m) {
    m = Decoration.mark({ class: `tok-${kind}` });
    markCache.set(kind, m);
  }
  return m;
}

class BreakpointMarker extends GutterMarker {
  toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = 'cm-bp-dot';
    el.textContent = '●';
    el.title = 'Breakpoint';
    return el;
  }
}
const bpMarker = new BreakpointMarker();
const debugLineDeco = Decoration.line({ class: 'cm-debug-active-line' });

const semanticHighlightField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setHighlightEffect)) deco = e.value;
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const breakpointField = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(set, tr) {
    set = set.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setBreakpointsEffect)) set = e.value;
    }
    return set;
  },
});

const debugActiveLineField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setDebugLineEffect)) {
        const ln = e.value;
        if (ln && ln >= 1 && ln <= tr.state.doc.lines) {
          deco = Decoration.set([debugLineDeco.range(tr.state.doc.line(ln).from)]);
        } else {
          deco = Decoration.none;
        }
      }
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const signatureTooltipField = StateField.define<Tooltip | null>({
  create: () => null,
  update(val, tr) {
    for (const e of tr.effects) {
      if (e.is(setSignatureTooltipEffect)) return e.value;
    }
    if (val && tr.docChanged) {
      return { ...val, pos: tr.changes.mapPos(val.pos) };
    }
    return val;
  },
  provide: (f) => showTooltip.from(f),
});

const abapCdsFoldExt = foldService.of((state, lineStart) => {
  const lineObj = state.doc.lineAt(lineStart);
  const lines: string[] = [];
  for (let i = 1; i <= state.doc.lines; i++) {
    lines.push(state.doc.line(i).text);
  }
  const range = computeAbapCdsFoldRange(lines, lineObj.number - 1);
  if (!range) return null;
  const fromLineObj = state.doc.line(range.fromLine + 1);
  const toLineObj = state.doc.line(range.toLine + 1);
  if (toLineObj.to <= fromLineObj.to) return null;
  return { from: fromLineObj.to, to: toLineObj.to };
});

function escapeHtml(s: string): string {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function posToLineCol(view: EditorView, pos: number): { line: number; column: number } {
  const clamped = Math.max(0, Math.min(view.state.doc.length, pos));
  const ln = view.state.doc.lineAt(clamped);
  return { line: ln.number, column: clamped - ln.from + 1 };
}

function hasUnclosedCallParen(view: EditorView, pos: number): boolean {
  const start = Math.max(0, pos - 2000);
  const slice = view.state.sliceDoc(start, pos);
  let depth = 0;
  for (let i = slice.length - 1; i >= 0; i--) {
    const ch = slice[i];
    if (ch === ')') depth++;
    else if (ch === '(') {
      if (depth === 0) return true;
      depth--;
    } else if (ch === '.' && depth === 0) {
      return false;
    }
  }
  return false;
}

function buildSignatureHelpTooltip(pos: number, sig: SignatureHelp): Tooltip {
  return {
    pos,
    above: true,
    strictSide: true,
    create() {
      const dom = document.createElement('div');
      dom.className = 'abap-sig-card';

      const nonRet = sig.parameters
        .map((p, idx) => ({ p, idx }))
        .filter(({ p }) => p.kind !== 'RETURNING');
      const retEntry = sig.parameters
        .map((p, idx) => ({ p, idx }))
        .find(({ p }) => p.kind === 'RETURNING');

      let html = `<div class="abap-sig-sig">`;
      if (nonRet.length === 0) {
        html += `<span class="abap-sig-name">${escapeHtml(sig.label)}</span>`;
      } else {
        const prefix = sig.label.includes('(')
          ? sig.label.slice(0, sig.label.indexOf('('))
          : sig.callableName;
        html += `<span class="abap-sig-name">${escapeHtml(prefix)}</span>( `;
        let lastKind = '';
        nonRet.forEach(({ p, idx }, i) => {
          if (p.kind !== lastKind) {
            if (i > 0) html += ' ';
            html += `<span class="abap-sig-kind">${escapeHtml(p.kind)}</span> `;
            lastKind = p.kind;
          } else {
            html += ', ';
          }
          const activeCls = idx === sig.activeParameter ? ' abap-sig-param-active' : '';
          const optTxt = p.optional ? ' OPTIONAL' : '';
          html += `<span class="abap-sig-param${activeCls}">${escapeHtml(p.name)} TYPE ${escapeHtml(p.typeName)}${optTxt}</span>`;
        });
        html += ' )';
        if (retEntry) {
          const retCls = retEntry.idx === sig.activeParameter ? ' abap-sig-param-active' : '';
          html += ` <span class="abap-sig-ret${retCls}">-&gt; ${escapeHtml(retEntry.p.typeName)}</span>`;
        }
      }
      html += `</div>`;

      if (sig.documentation) {
        html += `<div class="abap-sig-doc">${escapeHtml(sig.documentation)}</div>`;
      }
      dom.innerHTML = html;
      return { dom };
    },
  };
}

export function CodeMirrorPane() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const suppressSyncRef = useRef(false);
  const highlightSeqRef = useRef(0);
  const sigHelpSeqRef = useRef(0);
  const symbolsSeqRef = useRef(0);

  const [cursorLine, setCursorLine] = useState(1);
  const [cursorOffset, setCursorOffset] = useState(0);
  const [symbolMenuOpen, setSymbolMenuOpen] = useState(false);

  const files = usePlaygroundStore((s) => s.files);
  const openTabs = usePlaygroundStore((s) => s.openTabs);
  const activeFile = usePlaygroundStore((s) => s.activeFile);
  const activeFileSymbols = usePlaygroundStore((s) => s.activeFileSymbols);
  const diagnostics = usePlaygroundStore((s) => s.diagnostics);
  const breakpoints = usePlaygroundStore((s) => s.breakpoints);
  const debugTrace = usePlaygroundStore((s) => s.debugTrace);
  const debugStepIdx = usePlaygroundStore((s) => s.debugStepIdx);
  const pendingCursorTarget = usePlaygroundStore((s) => s.pendingCursorTarget);

  const selectFile = usePlaygroundStore((s) => s.selectFile);
  const closeTab = usePlaygroundStore((s) => s.closeTab);
  const importFiles = usePlaygroundStore((s) => s.importFiles);
  const importZipArchive = usePlaygroundStore((s) => s.importZipArchive);
  const jumpToLocation = usePlaygroundStore((s) => s.jumpToLocation);
  const setActiveFileSymbols = usePlaygroundStore((s) => s.setActiveFileSymbols);
  const clearPendingCursorTarget = usePlaygroundStore((s) => s.clearPendingCursorTarget);

  const refreshHighlight = async (view: EditorView, fileName: string) => {
    const seq = ++highlightSeqRef.current;
    try {
      const { data } = await wasmClient.highlight(fileName, view.state.doc.toString());
      if (seq !== highlightSeqRef.current) return;
      const docLen = view.state.doc.length;
      const ranges = [];
      for (const sp of data.spans || []) {
        const from = Math.max(0, Math.min(docLen, sp.startUtf16));
        const to = Math.max(from, Math.min(docLen, sp.endUtf16));
        if (from < to) ranges.push(markForKind(sp.kind).range(from, to));
      }
      view.dispatch({ effects: setHighlightEffect.of(Decoration.set(ranges, true)) });
    } catch {
      // Ignore cancelled highlight pass
    }
  };

  const refreshSymbols = async (fileName: string, content: string) => {
    const seq = ++symbolsSeqRef.current;
    const st = usePlaygroundStore.getState();
    try {
      const { data } = await wasmClient.documentSymbols(st.files, fileName, content);
      if (seq !== symbolsSeqRef.current) return;
      setActiveFileSymbols(data.symbols || []);
    } catch {
      // Ignore cancelled symbols pass
    }
  };

  const refreshSignatureHelp = async (view: EditorView, explicit = false) => {
    const pos = view.state.selection.main.head;
    if (!explicit && !hasUnclosedCallParen(view, pos)) {
      if (view.state.field(signatureTooltipField) !== null) {
        view.dispatch({ effects: setSignatureTooltipEffect.of(null) });
      }
      return;
    }
    const seq = ++sigHelpSeqRef.current;
    try {
      const st = usePlaygroundStore.getState();
      const { line, column } = posToLineCol(view, pos);
      const { data } = await wasmClient.signatureHelp(st.files, st.activeFile, line, column);
      if (seq !== sigHelpSeqRef.current) return;
      const sig = data?.signatureHelp ?? null;
      const curPos = view.state.selection.main.head;
      view.dispatch({
        effects: setSignatureTooltipEffect.of(sig ? buildSignatureHelpTooltip(curPos, sig) : null),
      });
    } catch {
      // Ignore cancelled signature-help pass
    }
  };

  const triggerGoToDefinition = async (view: EditorView, posOverride?: number) => {
    const pos = posOverride ?? view.state.selection.main.head;
    const { line, column } = posToLineCol(view, pos);
    const st = usePlaygroundStore.getState();
    try {
      const { data } = await wasmClient.findDefinition(st.files, st.activeFile, line, column);
      const def = data?.definition;
      if (def) {
        st.jumpToLocation(def.file, def.line, def.column);
      } else {
        st.setToastMessage('No definition found at cursor.');
      }
    } catch {
      st.setToastMessage('Go-to-Definition is unavailable in the current WASM bundle.');
    }
  };

  const triggerFindReferences = async (view: EditorView) => {
    const pos = view.state.selection.main.head;
    const { line, column } = posToLineCol(view, pos);
    const st = usePlaygroundStore.getState();
    try {
      const { data } = await wasmClient.findReferences(st.files, st.activeFile, line, column);
      const refs = data?.references ?? [];
      st.setReferences(refs, refs[0]?.symbol ?? null);
      if (refs.length === 0) {
        st.setToastMessage('No references found at cursor.');
      }
    } catch {
      st.setToastMessage('Find References is unavailable in the current WASM bundle.');
    }
  };

  const findQuickFixAtCursor = (
    fileName: string,
    line: number,
    offset: number,
    diags: CloudDiagnostic[]
  ): CloudDiagnostic | null => {
    const withFix = diags.filter((d) => d.loc.file === fileName && Boolean(d.quickFix));
    const exact = withFix.find(
      (d) => offset >= d.loc.startUtf16 && offset <= Math.max(d.loc.endUtf16, d.loc.startUtf16 + 1)
    );
    if (exact) return exact;
    return withFix.find((d) => d.loc.line === line) || null;
  };

  const applyDiagnosticQuickFix = (diag: CloudDiagnostic) => {
    const view = viewRef.current;
    const qf = diag.quickFix;
    if (!view || !qf) return;
    const len = view.state.doc.length;
    view.dispatch({
      changes: {
        from: Math.max(0, Math.min(len, qf.startUtf16)),
        to: Math.max(0, Math.min(len, qf.endUtf16)),
        insert: qf.replacement,
      },
    });
    view.focus();
  };

  // Mount CodeMirror 6 once
  useEffect(() => {
    if (!hostRef.current) return;
    const initialState = usePlaygroundStore.getState();
    const initialDoc =
      initialState.files.find((f) => f.name === initialState.activeFile)?.content || '';

    const completionSource = async (ctx: CompletionContext) => {
      const pos = ctx.pos;
      const line = ctx.state.doc.lineAt(pos);
      const before = line.text.slice(0, pos - line.from);
      const selectorTrig =
        before.endsWith('->') ||
        before.endsWith('=>') ||
        /[A-Za-z0-9_>]-$/.test(before) ||
        before.endsWith('@') ||
        before.endsWith('$') ||
        /\[\s*$/.test(before);
      const word = ctx.matchBefore(/[A-Za-z0-9_<>@$#%/]+/);
      if (!ctx.explicit && !selectorTrig && (!word || word.to - word.from < 2)) {
        return null;
      }
      const st = usePlaygroundStore.getState();
      const { data } = await wasmClient.complete(st.files, st.activeFile, pos);
      if (!data.items || data.items.length === 0) return null;
      return {
        from: data.fromUtf16,
        to: data.toUtf16,
        validFor: /^[A-Za-z0-9_<>@$#%/]*$/,
        options: data.items.map((it) => {
          const spec = {
            label: it.label,
            type: it.kind,
            detail: it.detail,
            info: it.documentation,
            boost: it.boost,
          };
          return it.snippet ? snippetCompletion(it.snippet, spec) : spec;
        }),
      };
    };

    const hoverExt = hoverTooltip(async (_v, pos) => {
      const st = usePlaygroundStore.getState();
      const { data } = await wasmClient.hover(st.files, st.activeFile, pos);
      const h = data?.hover;
      if (!h) return null;
      return {
        pos: h.startUtf16,
        end: h.endUtf16,
        above: true,
        create() {
          const dom = document.createElement('div');
          dom.className = 'abap-hover-card';
          let html = `<div class="abap-hover-cat">${escapeHtml(h.category)}</div>`;
          html += `<div class="abap-hover-sig">${escapeHtml(h.signature)}</div>`;
          if (h.documentation) {
            html += `<div style="margin-bottom:5px;">${escapeHtml(h.documentation)}</div>`;
          }
          if (h.fields && h.fields.length > 0) {
            const rows = h.fields
              .slice(0, 10)
              .map(
                ([fn, ft]) =>
                  `<tr><td><b>${escapeHtml(fn)}</b></td><td style="text-align:right;color:var(--tok-type)">${escapeHtml(ft)}</td></tr>`
              )
              .join('');
            html += `<table class="abap-hover-fields"><tbody>${rows}</tbody></table>`;
          }
          dom.innerHTML = html;
          return { dom };
        },
      };
    });

    const linterExt = linter(
      async (v): Promise<CmDiagnostic[]> => {
        const st = usePlaygroundStore.getState();
        const diags = await st.runCheck();
        const fileDiags = diags.filter((d) => d.loc.file === st.activeFile);
        const docLen = v.state.doc.length;
        return fileDiags.map((d) => {
          const from = Math.max(0, Math.min(docLen, d.loc.startUtf16));
          const to = Math.max(from, Math.min(docLen, Math.max(from + 1, d.loc.endUtf16)));
          const item: CmDiagnostic = {
            from,
            to,
            severity: d.severity === 'warning' ? 'warning' : 'error',
            message: `[${d.code}] ${d.message}`,
          };
          if (d.quickFix) {
            const qf = d.quickFix;
            item.actions = [
              {
                name: `⚡ ${qf.title}`,
                apply(view) {
                  const len = view.state.doc.length;
                  view.dispatch({
                    changes: {
                      from: Math.max(0, Math.min(len, qf.startUtf16)),
                      to: Math.max(0, Math.min(len, qf.endUtf16)),
                      insert: qf.replacement,
                    },
                  });
                },
              },
            ];
          }
          return item;
        });
      },
      { delay: 160 }
    );

    const bpGutter = gutter({
      class: 'cm-breakpoint-gutter',
      markers: (v) => v.state.field(breakpointField),
      initialSpacer: () => bpMarker,
      domEventHandlers: {
        mousedown(v, line) {
          const lineNo = v.state.doc.lineAt(line.from).number;
          const st = usePlaygroundStore.getState();
          st.toggleBreakpoint(st.activeFile, lineNo);
          return true;
        },
      },
    });

    const view = new EditorView({
      state: EditorState.create({
        doc: initialDoc,
        extensions: [
          EditorState.allowMultipleSelections.of(true),
          breakpointField,
          bpGutter,
          lineNumbers(),
          foldGutter({
            openText: '▾',
            closedText: '▸',
          }),
          abapCdsFoldExt,
          highlightActiveLineGutter(),
          highlightActiveLine(),
          history(),
          drawSelection(),
          bracketMatching(),
          closeBrackets(),
          lintGutter(),
          semanticHighlightField,
          debugActiveLineField,
          signatureTooltipField,
          linterExt,
          hoverExt,
          EditorView.domEventHandlers({
            mousedown(event, v) {
              if ((event.ctrlKey || event.metaKey) && event.button === 0) {
                const pos = v.posAtCoords({ x: event.clientX, y: event.clientY });
                if (pos !== null) {
                  event.preventDefault();
                  void triggerGoToDefinition(v, pos);
                  return true;
                }
              }
              return false;
            },
          }),
          autocompletion({
            override: [completionSource],
            activateOnTyping: true,
            defaultKeymap: true,
          }),
          keymap.of([
            {
              key: 'Mod-d',
              run: selectNextOccurrence,
              preventDefault: true,
            },
            {
              key: 'Mod-Shift-f',
              run: () => {
                usePlaygroundStore.getState().setWorkspaceSearchOpen(true);
                return true;
              },
            },
            {
              key: 'Mod-.',
              run: (v) => {
                const st = usePlaygroundStore.getState();
                const pos = v.state.selection.main.head;
                const ln = v.state.doc.lineAt(pos).number;
                const diag = findQuickFixAtCursor(st.activeFile, ln, pos, st.diagnostics);
                if (diag?.quickFix) {
                  const len = v.state.doc.length;
                  v.dispatch({
                    changes: {
                      from: Math.max(0, Math.min(len, diag.quickFix.startUtf16)),
                      to: Math.max(0, Math.min(len, diag.quickFix.endUtf16)),
                      insert: diag.quickFix.replacement,
                    },
                  });
                  return true;
                }
                return false;
              },
            },
            {
              key: 'F12',
              run: (v) => {
                void triggerGoToDefinition(v);
                return true;
              },
            },
            {
              key: 'F3',
              run: (v) => {
                void triggerGoToDefinition(v);
                return true;
              },
            },
            {
              key: 'Shift-F12',
              run: (v) => {
                void triggerFindReferences(v);
                return true;
              },
            },
            {
              key: 'Mod-Shift-Space',
              run: (v) => {
                void refreshSignatureHelp(v, true);
                return true;
              },
            },
            {
              key: 'Escape',
              run: (v) => {
                if (v.state.field(signatureTooltipField) !== null) {
                  v.dispatch({ effects: setSignatureTooltipEffect.of(null) });
                  return true;
                }
                return false;
              },
            },
            {
              key: 'F9',
              run: () => {
                void usePlaygroundStore.getState().runConsole();
                return true;
              },
            },
            {
              key: 'F8',
              run: () => {
                const st = usePlaygroundStore.getState();
                if (st.debugTrace && st.activeOutputTab === 'debug') {
                  st.debugContinue();
                } else {
                  void st.runDataPreview(null);
                }
                return true;
              },
            },
            {
              key: 'Shift-F1',
              run: () => {
                void usePlaygroundStore.getState().formatActiveFile();
                return true;
              },
            },
            {
              key: 'Mod-k',
              run: () => {
                usePlaygroundStore.getState().setCommandPaletteOpen(true);
                return true;
              },
            },
            {
              key: 'F5',
              run: () => {
                const st = usePlaygroundStore.getState();
                if (!st.debugTrace) return false;
                st.debugStepInto();
                return true;
              },
            },
            {
              key: 'F6',
              run: () => {
                const st = usePlaygroundStore.getState();
                if (!st.debugTrace) return false;
                st.debugStepOver();
                return true;
              },
            },
            {
              key: 'F7',
              run: () => {
                const st = usePlaygroundStore.getState();
                if (!st.debugTrace) return false;
                st.debugStepOut();
                return true;
              },
            },
            ...foldKeymap,
            ...closeBracketsKeymap,
            ...completionKeymap,
            ...defaultKeymap,
            ...historyKeymap,
            ...searchKeymap,
            indentWithTab,
          ]),
          EditorView.updateListener.of((u) => {
            if (u.docChanged && !suppressSyncRef.current) {
              const st = usePlaygroundStore.getState();
              const txt = u.state.doc.toString();
              st.updateFileContent(st.activeFile, txt);
              void refreshHighlight(u.view, st.activeFile);
              void refreshSymbols(st.activeFile, txt);

              const head = u.state.selection.main.head;
              const two = u.state.sliceDoc(Math.max(0, head - 2), head);
              const three = u.state.sliceDoc(Math.max(0, head - 3), head);
              if (two === '->' || two === '=>' || /[A-Za-z0-9_>]-$/.test(three)) {
                setTimeout(() => startCompletion(u.view), 10);
              }
            }
            if (u.selectionSet || u.docChanged) {
              const head = u.state.selection.main.head;
              const ln = u.state.doc.lineAt(head).number;
              setCursorLine(ln);
              setCursorOffset(head);
            }
            if ((u.docChanged || u.selectionSet) && !suppressSyncRef.current) {
              void refreshSignatureHelp(u.view);
            }
          }),
        ],
      }),
      parent: hostRef.current,
    });

    viewRef.current = view;
    void refreshHighlight(view, initialState.activeFile);
    void refreshSymbols(initialState.activeFile, initialDoc);

    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  // Sync external file switches / Pretty Printer updates / Go-to-Definition jumps into CodeMirror
  const activeContent = files.find((f) => f.name === activeFile)?.content ?? '';
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (view.state.doc.toString() !== activeContent) {
      suppressSyncRef.current = true;
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: activeContent },
        effects: setSignatureTooltipEffect.of(null),
      });
      suppressSyncRef.current = false;
    }
    if (pendingCursorTarget && pendingCursorTarget.file === activeFile) {
      const doc = view.state.doc;
      const lineNo = Math.max(1, Math.min(doc.lines, pendingCursorTarget.line));
      const lineObj = doc.line(lineNo);
      const colOff = Math.max(0, Math.min(lineObj.length, pendingCursorTarget.column - 1));
      const targetPos = lineObj.from + colOff;
      view.dispatch({
        selection: { anchor: targetPos },
        effects: EditorView.scrollIntoView(targetPos, { y: 'center' }),
      });
      setCursorLine(lineNo);
      setCursorOffset(targetPos);
      view.focus();
      clearPendingCursorTarget();
    }
    setSymbolMenuOpen(false);
    void refreshHighlight(view, activeFile);
    void refreshSymbols(activeFile, activeContent);
  }, [activeFile, activeContent, pendingCursorTarget, clearPendingCursorTarget]);

  // Sync breakpoint dots & active debugger line into CodeMirror
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const doc = view.state.doc;
    const lines = breakpoints[activeFile] || [];
    const markers = lines
      .filter((ln) => ln >= 1 && ln <= doc.lines)
      .map((ln) => bpMarker.range(doc.line(ln).from));

    let activeDebugLine: number | null = null;
    if (debugTrace && debugTrace.steps[debugStepIdx]) {
      const step = debugTrace.steps[debugStepIdx];
      if (step.loc.file === activeFile) {
        activeDebugLine = step.loc.line;
      }
    }

    const effects: StateEffect<unknown>[] = [
      setBreakpointsEffect.of(RangeSet.of(markers, true)),
      setDebugLineEffect.of(activeDebugLine),
    ];
    if (activeDebugLine && activeDebugLine >= 1 && activeDebugLine <= doc.lines) {
      effects.push(EditorView.scrollIntoView(doc.line(activeDebugLine).from, { y: 'center' }));
    }
    view.dispatch({ effects });
  }, [activeFile, activeContent, breakpoints, debugTrace, debugStepIdx]);

  // Compute current breadcrumb symbol based on cursor line
  const activeSymbol = useMemo(() => {
    let best = null;
    for (const sym of activeFileSymbols) {
      if (sym.line <= cursorLine) best = sym;
      else break;
    }
    return best;
  }, [activeFileSymbols, cursorLine]);

  // Compute active Quick Fix at cursor
  const cursorQuickFixDiag = useMemo(
    () => findQuickFixAtCursor(activeFile, cursorLine, cursorOffset, diagnostics),
    [activeFile, cursorLine, cursorOffset, diagnostics]
  );

  // Drag-and-drop file import (supports abapGit `.zip` + all 13 AFF file types!)
  const onDropFiles = async (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.files || e.dataTransfer.files.length === 0) return;
    e.preventDefault();
    const dropped = [];
    for (const file of Array.from(e.dataTransfer.files)) {
      if (file.name.toLowerCase().endsWith('.zip')) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        await importZipArchive(bytes, file.name);
      } else {
        const content = await file.text();
        dropped.push({ name: file.name, content });
      }
    }
    if (dropped.length > 0) {
      importFiles(dropped);
    }
  };

  return (
    <div
      className="ide-editor-pane"
      style={{ flex: 1.15 }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => void onDropFiles(e)}
    >
      <div className="ide-file-tabs" role="tablist" aria-label="Open Editor Files">
        {openTabs.map((tabName) => (
          <div
            key={tabName}
            role="tab"
            tabIndex={0}
            aria-selected={tabName === activeFile}
            className={`ide-file-tab ${tabName === activeFile ? 'active' : ''}`}
            onClick={() => selectFile(tabName)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                selectFile(tabName);
              }
            }}
            data-testid={`editor-tab-${tabName}`}
          >
            <span>{tabName}</span>
            {openTabs.length > 1 && (
              <button
                type="button"
                className="ide-file-tab-close"
                aria-label={`Close ${tabName}`}
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(tabName);
                }}
              >
                ×
              </button>
            )}
          </div>
        ))}
      </div>

      {/* Compact Breadcrumb Bar + Floating Quick-Fix Lightbulb */}
      <div className="ide-breadcrumbs" data-testid="editor-breadcrumbs">
        <div className="ide-breadcrumb-trail">
          <span className="ide-bc-crumb">$TMP</span>
          <span className="ide-bc-sep" aria-hidden="true">
            ›
          </span>
          <span className="ide-bc-crumb ide-bc-file">{activeFile}</span>
          {activeSymbol && (
            <>
              <span className="ide-bc-sep" aria-hidden="true">
                ›
              </span>
              {activeSymbol.containerName && (
                <>
                  <span className="ide-bc-crumb">{activeSymbol.containerName}</span>
                  <span className="ide-bc-sep" aria-hidden="true">
                    ›
                  </span>
                </>
              )}
              <button
                type="button"
                className="ide-bc-symbol-btn"
                onClick={() => setSymbolMenuOpen((v) => !v)}
                aria-expanded={symbolMenuOpen}
                data-testid="breadcrumb-symbol-btn"
              >
                {activeSymbol.name} ▾
              </button>
            </>
          )}
          <span className="ide-bc-line">Ln {cursorLine}</span>
        </div>

        {cursorQuickFixDiag?.quickFix && (
          <button
            type="button"
            className="ide-quickfix-bulb"
            title="Apply Quick Fix (Ctrl/Cmd + .)"
            onClick={() => applyDiagnosticQuickFix(cursorQuickFixDiag)}
            data-testid="editor-quickfix-bulb"
          >
            💡 Quick Fix: {cursorQuickFixDiag.quickFix.title}
          </button>
        )}

        {symbolMenuOpen && activeFileSymbols.length > 0 && (
          <div className="ide-bc-dropdown" role="menu">
            {activeFileSymbols.map((sym, idx) => (
              <button
                key={`${sym.name}:${sym.line}:${idx}`}
                type="button"
                role="menuitem"
                className="ide-bc-dropdown-item"
                onClick={() => {
                  setSymbolMenuOpen(false);
                  jumpToLocation(activeFile, sym.line, sym.column);
                }}
              >
                <span className="ide-tree-badge">{sym.kind.slice(0, 3).toUpperCase()}</span>
                <span>{sym.containerName ? `${sym.containerName} → ${sym.name}` : sym.name}</span>
                <span style={{ marginLeft: 'auto', color: 'var(--ide-muted)', fontSize: 11 }}>
                  :{sym.line}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div ref={hostRef} className="ide-cm-host" data-testid="codemirror-host" />
    </div>
  );
}
