// hugo/assets/js/abap-playground-embed.ts
//
// Zero-overhead inline ABAP Cloud & CDS WebAssembly Playground island (`[data-abap-playground]`).
// - No-ops immediately on tutorial pages without `[data-abap-playground]`.
// - Defers downloading `/js/abap-wasm/abap_cloud_wasm_bg.wasm` until the learner clicks
//   Run (F9), Data Preview (F8), or Pretty Printer (Shift+F1).
// - Supports multi-file tabs (.ddls.asddls / .bdef.asbdef / .abap) and 1-click
//   "Open in Full IDE" (`/abap-playground/#ws=z...`) carrying live edits across!

interface PlaygroundFile {
  name: string;
  lang?: string;
  content: string;
}

interface WasmApi {
  runWorkspaceJson(req: string): string;
  previewEntityJson(req: string): string;
  formatSourceJson(req: string): string;
}

let wasmPromise: Promise<WasmApi> | null = null;

function loadAbapWasm(): Promise<WasmApi> {
  if (!wasmPromise) {
    wasmPromise = (async () => {
      const wasmJsUrl = '/vendor/abap-wasm/abap_cloud_wasm.js';
      const wasmBinUrl = '/vendor/abap-wasm/abap_cloud_wasm_bg.wasm';
      // Dynamic import bypasses esbuild bundling so WASM stays 100% lazy!
      const dynImport = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
      const mod = await dynImport(wasmJsUrl);
      await mod.default(wasmBinUrl);
      return mod as WasmApi;
    })();
  }
  return wasmPromise;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function encodeFullIdeHash(
  files: PlaygroundFile[],
  active: string,
  title: string,
): Promise<string> {
  const payload = {
    v: 1,
    title,
    active,
    files: files.map((f) => ({ name: f.name, content: f.content })),
  };
  const raw = new TextEncoder().encode(JSON.stringify(payload));
  if (typeof CompressionStream === 'function') {
    const cs = new CompressionStream('deflate-raw');
    const w = cs.writable.getWriter();
    void w.write(raw as unknown as BufferSource);
    void w.close();
    const compressed = new Uint8Array(await new Response(cs.readable).arrayBuffer());
    return `ws=z.${bytesToBase64Url(compressed)}`;
  }
  return `ws=u.${bytesToBase64Url(raw)}`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderRunOutput(res: any): string {
  const parts: string[] = [];
  if (Array.isArray(res.diagnostics) && res.diagnostics.length > 0) {
    for (const d of res.diagnostics) {
      const qf = d.quickFix ? ` — Quick Fix: <code>${escapeHtml(d.quickFix.replacement)}</code>` : '';
      parts.push(
        `<div class="tut-abap-pg__diag">[${escapeHtml(d.code)}] Line ${d.loc?.line ?? 1}: ${escapeHtml(d.message)}${qf}</div>`,
      );
    }
  }
  const exec = res.execution;
  if (exec) {
    if (exec.runtimeError) {
      parts.push(
        `<div class="tut-abap-pg__diag">${escapeHtml(exec.runtimeError.exceptionClass)} (Line ${exec.runtimeError.loc?.line ?? 1}): ${escapeHtml(exec.runtimeError.message)}</div>`,
      );
    }
    for (const entry of exec.console?.entries ?? []) {
      if (entry.label) {
        parts.push(`<div class="tut-abap-pg__label">${escapeHtml(entry.label)}</div>`);
      }
      if (entry.kind === 'table' && Array.isArray(entry.columns)) {
        const ths = entry.columns.map((c: string) => `<th>${escapeHtml(c)}</th>`).join('');
        const trs = (entry.rows ?? [])
          .map(
            (r: string[]) =>
              `<tr>${r.map((cell) => `<td>${escapeHtml(String(cell))}</td>`).join('')}</tr>`,
          )
          .join('');
        parts.push(
          `<div class="tut-abap-pg__table-wrap"><table class="tut-abap-pg__table"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`,
        );
      } else if (entry.text !== undefined) {
        parts.push(`<pre class="tut-abap-pg__console-text">${escapeHtml(String(entry.text))}</pre>`);
      }
    }
    if (Array.isArray(exec.unitTests) && exec.unitTests.length > 0) {
      const items = exec.unitTests
        .map((u: any) => {
          const icon = u.passed ? 'PASS' : 'FAIL';
          const cls = u.passed ? 'is-pass' : 'is-fail';
          const detail = u.failureMessage ? ` — ${escapeHtml(u.failureMessage)}` : '';
          return `<div class="tut-abap-pg__unit ${cls}">[${icon}] ${escapeHtml(u.className)}=>${escapeHtml(u.methodName)}${detail}</div>`;
        })
        .join('');
      parts.push(`<div class="tut-abap-pg__units">${items}</div>`);
    }
    if (parts.length === 0) {
      parts.push(
        `<div class="tut-abap-pg__muted">Executed (${exec.fuelUsed ?? 0} VM steps, sy-subrc = ${exec.sy?.subrc ?? 0}).</div>`,
      );
    }
  }
  return parts.join('');
}

function hydratePlayground(root: HTMLElement): void {
  const jsonEl = root.querySelector<HTMLScriptElement>('script.tut-abap-playground-files');
  if (!jsonEl) return;

  let files: PlaygroundFile[] = [];
  try {
    files = JSON.parse(jsonEl.textContent || '[]');
  } catch {
    return;
  }
  if (!Array.isArray(files) || files.length === 0) return;

  const title = root.dataset.title || 'ABAP Cloud & CDS Playground';
  const defaultEntity = root.dataset.entity || '';
  const runUnitByDefault = root.dataset.unit === 'true';
  let activeIdx = 0;

  root.innerHTML = '';
  root.classList.add('tut-abap-pg--ready');

  const header = document.createElement('div');
  header.className = 'tut-abap-pg__header';

  const titleSpan = document.createElement('span');
  titleSpan.className = 'tut-abap-pg__title';
  titleSpan.textContent = title;

  const actions = document.createElement('div');
  actions.className = 'tut-abap-pg__actions';

  const runBtn = document.createElement('button');
  runBtn.type = 'button';
  runBtn.className = 'tut-abap-pg__btn tut-abap-pg__btn--primary';
  runBtn.textContent = 'Run (F9)';

  const previewBtn = document.createElement('button');
  previewBtn.type = 'button';
  previewBtn.className = 'tut-abap-pg__btn';
  previewBtn.textContent = 'Data Preview (F8)';
  if (!defaultEntity && !files.some((f) => f.name.includes('.ddls'))) {
    previewBtn.style.display = 'none';
  }

  const fmtBtn = document.createElement('button');
  fmtBtn.type = 'button';
  fmtBtn.className = 'tut-abap-pg__btn';
  fmtBtn.textContent = 'Pretty Printer';

  const openIdeBtn = document.createElement('button');
  openIdeBtn.type = 'button';
  openIdeBtn.className = 'tut-abap-pg__btn';
  openIdeBtn.textContent = 'Open in Full IDE ↗';

  actions.append(runBtn, previewBtn, fmtBtn, openIdeBtn);
  header.append(titleSpan, actions);

  const tabs = document.createElement('div');
  tabs.className = 'tut-abap-pg__tabs';

  const editor = document.createElement('textarea');
  editor.className = 'tut-abap-pg__editor';
  editor.spellcheck = false;
  editor.rows = Math.min(18, Math.max(6, files[0].content.split('\n').length));
  editor.value = files[0].content;

  const outPane = document.createElement('div');
  outPane.className = 'tut-abap-pg__output';
  outPane.hidden = true;

  const renderTabs = () => {
    tabs.innerHTML = '';
    files.forEach((f, idx) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tut-abap-pg__tab' + (idx === activeIdx ? ' is-active' : '');
      b.textContent = f.name;
      b.addEventListener('click', () => {
        files[activeIdx].content = editor.value;
        activeIdx = idx;
        editor.value = files[activeIdx].content;
        renderTabs();
      });
      tabs.appendChild(b);
    });
  };
  renderTabs();

  const doRun = async () => {
    files[activeIdx].content = editor.value;
    outPane.hidden = false;
    outPane.innerHTML = '<div class="tut-abap-pg__muted">Loading ABAP Cloud WebAssembly VM…</div>';
    try {
      const wasm = await loadAbapWasm();
      const res = JSON.parse(
        wasm.runWorkspaceJson(
          JSON.stringify({
            files: files.map((f) => ({ name: f.name, content: f.content })),
            runUnitTests: runUnitByDefault,
          }),
        ),
      );
      outPane.innerHTML = renderRunOutput(res);
    } catch (err: any) {
      outPane.innerHTML = `<div class="tut-abap-pg__diag">Failed to execute ABAP WASM: ${escapeHtml(err?.message || String(err))}</div>`;
    }
  };

  const doPreview = async () => {
    files[activeIdx].content = editor.value;
    const entity =
      defaultEntity ||
      files
        .find((f) => f.name.includes('.ddls'))
        ?.content.match(/define\s+(?:root\s+)?view\s+entity\s+([A-Za-z0-9_/]+)/i)?.[1] ||
      '/DMO/FLIGHT';
    outPane.hidden = false;
    outPane.innerHTML = `<div class="tut-abap-pg__muted">Running F8 Data Preview for ${escapeHtml(entity)}…</div>`;
    try {
      const wasm = await loadAbapWasm();
      const res = JSON.parse(
        wasm.previewEntityJson(
          JSON.stringify({
            files: files.map((f) => ({ name: f.name, content: f.content })),
            entityName: entity,
            maxRows: 50,
          }),
        ),
      );
      if (res.preview) {
        const cols = (res.preview.columns ?? [])
          .map(([c]: [string, string]) => `<th>${escapeHtml(c)}</th>`)
          .join('');
        const rows = (res.preview.rows ?? [])
          .map(
            (r: string[]) =>
              `<tr>${r.map((cell) => `<td>${escapeHtml(String(cell))}</td>`).join('')}</tr>`,
          )
          .join('');
        outPane.innerHTML = `<div class="tut-abap-pg__label">${escapeHtml(res.preview.entityName)} (${res.preview.rowCount} rows)</div><div class="tut-abap-pg__table-wrap"><table class="tut-abap-pg__table"><thead><tr>${cols}</tr></thead><tbody>${rows}</tbody></table></div>`;
      } else {
        outPane.innerHTML = renderRunOutput(res);
      }
    } catch (err: any) {
      outPane.innerHTML = `<div class="tut-abap-pg__diag">${escapeHtml(err?.message || String(err))}</div>`;
    }
  };

  const doFormat = async () => {
    files[activeIdx].content = editor.value;
    try {
      const wasm = await loadAbapWasm();
      const res = JSON.parse(
        wasm.formatSourceJson(
          JSON.stringify({
            fileName: files[activeIdx].name,
            content: editor.value,
          }),
        ),
      );
      if (typeof res.formatted === 'string') {
        editor.value = res.formatted;
        files[activeIdx].content = res.formatted;
      }
    } catch {
      // ignore
    }
  };

  runBtn.addEventListener('click', () => void doRun());
  previewBtn.addEventListener('click', () => void doPreview());
  fmtBtn.addEventListener('click', () => void doFormat());
  openIdeBtn.addEventListener('click', async () => {
    files[activeIdx].content = editor.value;
    const hash = await encodeFullIdeHash(files, files[activeIdx].name, title);
    window.open(`/abap-playground/#${hash}`, '_blank', 'noopener');
  });

  editor.addEventListener('keydown', (ev) => {
    if (ev.key === 'F9') {
      ev.preventDefault();
      void doRun();
    } else if (ev.key === 'F8') {
      ev.preventDefault();
      void doPreview();
    } else if (ev.key === 'F1' && ev.shiftKey) {
      ev.preventDefault();
      void doFormat();
    } else if (ev.key === 'Tab') {
      ev.preventDefault();
      const start = editor.selectionStart;
      const end = editor.selectionEnd;
      editor.value = editor.value.slice(0, start) + '  ' + editor.value.slice(end);
      editor.selectionStart = editor.selectionEnd = start + 2;
    }
  });

  root.append(header, tabs, editor, outPane);
}

function initAllPlaygrounds(): void {
  const nodes = document.querySelectorAll<HTMLElement>('[data-abap-playground]');
  if (nodes.length === 0) return;
  nodes.forEach(hydratePlayground);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initAllPlaygrounds);
} else {
  initAllPlaygrounds();
}
