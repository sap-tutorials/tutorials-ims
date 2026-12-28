import { useEffect, useRef } from 'react';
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
import { bracketMatching } from '@codemirror/language';
import { linter, lintGutter, type Diagnostic as CmDiagnostic } from '@codemirror/lint';
import { searchKeymap } from '@codemirror/search';
import { wasmClient } from '../lib/wasm-client';
import { usePlaygroundStore } from '../store/usePlaygroundStore';

const setHighlightEffect = StateEffect.define<DecorationSet>();
const setBreakpointsEffect = StateEffect.define<RangeSet<GutterMarker>>();
const setDebugLineEffect = StateEffect.define<number | null>();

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

function escapeHtml(s: string): string {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export function CodeMirrorPane() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const suppressSyncRef = useRef(false);
  const highlightSeqRef = useRef(0);

  const files = usePlaygroundStore((s) => s.files);
  const openTabs = usePlaygroundStore((s) => s.openTabs);
  const activeFile = usePlaygroundStore((s) => s.activeFile);
  const breakpoints = usePlaygroundStore((s) => s.breakpoints);
  const debugTrace = usePlaygroundStore((s) => s.debugTrace);
  const debugStepIdx = usePlaygroundStore((s) => s.debugStepIdx);

  const selectFile = usePlaygroundStore((s) => s.selectFile);
  const closeTab = usePlaygroundStore((s) => s.closeTab);
  const importFiles = usePlaygroundStore((s) => s.importFiles);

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
          breakpointField,
          bpGutter,
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          history(),
          drawSelection(),
          bracketMatching(),
          closeBrackets(),
          lintGutter(),
          semanticHighlightField,
          debugActiveLineField,
          linterExt,
          hoverExt,
          autocompletion({
            override: [completionSource],
            activateOnTyping: true,
            defaultKeymap: true,
          }),
          keymap.of([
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

              const head = u.state.selection.main.head;
              const two = u.state.sliceDoc(Math.max(0, head - 2), head);
              const three = u.state.sliceDoc(Math.max(0, head - 3), head);
              if (two === '->' || two === '=>' || /[A-Za-z0-9_>]-$/.test(three)) {
                setTimeout(() => startCompletion(u.view), 10);
              }
            }
          }),
        ],
      }),
      parent: hostRef.current,
    });

    viewRef.current = view;
    void refreshHighlight(view, initialState.activeFile);

    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  // Sync external file switches / Pretty Printer updates into CodeMirror
  const activeContent = files.find((f) => f.name === activeFile)?.content ?? '';
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (view.state.doc.toString() !== activeContent) {
      suppressSyncRef.current = true;
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: activeContent },
      });
      suppressSyncRef.current = false;
    }
    void refreshHighlight(view, activeFile);
  }, [activeFile, activeContent]);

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

  // Drag-and-drop file import onto editor pane
  const onDropFiles = async (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.files || e.dataTransfer.files.length === 0) return;
    e.preventDefault();
    const dropped = [];
    for (const file of Array.from(e.dataTransfer.files)) {
      const content = await file.text();
      dropped.push({ name: file.name, content });
    }
    importFiles(dropped);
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
            aria-selected={tabName === activeFile}
            className={`ide-file-tab ${tabName === activeFile ? 'active' : ''}`}
            onClick={() => selectFile(tabName)}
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

      <div ref={hostRef} className="ide-cm-host" data-testid="codemirror-host" />
    </div>
  );
}
