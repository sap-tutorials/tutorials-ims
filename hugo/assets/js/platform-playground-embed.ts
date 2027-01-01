// hugo/assets/js/platform-playground-embed.ts
//
// Zero-overhead inline SAP Business AI Platform WebAssembly Playground island (`[data-platform-playground]`).
// Supports SAP CAP (`cap`), Python (`python`), SAP Business AI Platform Simulator (`platform`),
// and end-to-end Platform Mesh (`mesh`) — 100% client-side in pure-Rust WebAssembly.
// - No-ops immediately on tutorial pages without `[data-platform-playground]`.
// - Provides instant zero-WASM syntax highlighting (CDS / JS / Python / YAML / JSON / CLI / CSV)
//   on initial render and upgrades to compiler-backed `wasm.highlightSourceJson` once WASM loads.
// - Defers downloading `/vendor/platform-wasm/sap_platform_wasm_bg.wasm` until the learner clicks
//   Run (F9) or an action button.
// - Preserves strict CSP (`script-src 'self' 'wasm-unsafe-eval'`) and requires zero COOP/COEP.
// - 1-click "Open in Full SAP Business AI Platform Playground" (`/platform-playground/#ws=z...`).

export type PlatformRuntime = 'cap' | 'python' | 'platform' | 'mesh';

export type PlatformPlaygroundMode = 'standard' | 'notebook' | 'terminal' | 'repl';

export interface PlatformPlaygroundFile {
  name: string;
  lang?: string;
  content: string;
}

export interface HighlightSpan {
  startUtf16: number;
  endUtf16: number;
  kind: string;
}

export interface PlatformDeepLinkOptions {
  runtime: PlatformRuntime;
  mode?: PlatformPlaygroundMode;
  title: string;
  active: string;
  request?: string;
  command?: string;
  persona?: string;
  files: PlatformPlaygroundFile[];
}

export interface ParsedHttpRequest {
  method: string;
  path: string;
}

export interface NotebookCellInput {
  id: string;
  kind: 'code' | 'markdown';
  source: string;
}

export interface NotebookTableOutput {
  title?: string;
  columns: string[];
  rows: unknown[][];
  totalRows?: number;
}

export interface NotebookChartSeriesPoint {
  label: string;
  value: number;
}

export interface NotebookChartOutput {
  title: string;
  kind: 'bar' | 'line' | string;
  xLabel?: string;
  yLabel?: string;
  series: NotebookChartSeriesPoint[];
}

export interface NotebookCellResult {
  id: string;
  kind: 'code' | 'markdown';
  executionCount?: number | null;
  ok: boolean;
  stdout?: string[];
  resultText?: string;
  tables?: NotebookTableOutput[];
  charts?: NotebookChartOutput[];
  error?: string;
  fuelUsed?: number;
}

export interface PythonNotebookResponse {
  ok: boolean;
  cells: NotebookCellResult[];
  totalFuelUsed?: number;
  diagnostics?: any[];
}

export interface CliOutputLine {
  text: string;
  ansiKind?: string;
}

export interface PlatformCliSessionResponse {
  ok: boolean;
  cwd?: string;
  prompt?: string;
  lines: CliOutputLine[];
  completions?: string[];
  topology?: unknown;
  vcapServices?: unknown;
  mtaGraph?: unknown;
  events?: unknown[];
  auditLog?: unknown[];
}

export interface CapReplResponse {
  ok: boolean;
  output?: string;
  value?: unknown;
  console?: any[];
  diagnostics?: any[];
  fuelUsed?: number;
}

interface PlatformWasmApi {
  runCapWorkspaceJson(req: string): string;
  compileCapCdsJson(req: string): string;
  runPythonWorkspaceJson(req: string): string;
  runPlatformSimJson(req: string): string;
  runMeshRequestJson(req: string): string;
  runPythonNotebookJson?(req: string): string;
  runPlatformCliSessionJson?(req: string): string;
  runCapReplJson?(req: string): string;
  highlightSourceJson?(req: string): string;
}

let wasmPromise: Promise<PlatformWasmApi> | null = null;
let loadedWasm: PlatformWasmApi | null = null;

function loadPlatformWasm(): Promise<PlatformWasmApi> {
  if (!wasmPromise) {
    wasmPromise = (async () => {
      const wasmJsUrl = new URL(
        '/vendor/platform-wasm/sap_platform_wasm.js',
        window.location.origin,
      ).href;
      const wasmBinUrl = '/vendor/platform-wasm/sap_platform_wasm_bg.wasm';
      // Runtime URL prevents esbuild from bundling the WASM glue (stays 100% lazy)
      // while avoiding dynamic Function-constructor evaluation blocked by strict CSP (`script-src 'self' 'wasm-unsafe-eval'`).
      const mod: any = await import(/* @vite-ignore */ wasmJsUrl);
      await mod.default(wasmBinUrl);
      loadedWasm = mod as PlatformWasmApi;
      return loadedWasm;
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

export async function encodePlatformIdeHash(opts: PlatformDeepLinkOptions): Promise<string> {
  const payload: Record<string, unknown> = {
    v: 1,
    runtime: opts.runtime,
    title: opts.title,
    active: opts.active,
    files: opts.files.map((f) => ({ name: f.name, content: f.content })),
  };
  if (opts.mode && opts.mode !== 'standard') payload.mode = opts.mode;
  if (opts.request) payload.request = opts.request;
  if (opts.command) payload.command = opts.command;
  if (opts.persona) payload.persona = opts.persona;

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

const VALID_TOK_KINDS = new Set([
  'keyword',
  'type',
  'definition',
  'function',
  'variable',
  'variable_special',
  'string',
  'number',
  'comment',
  'doc_comment',
  'annotation',
  'enum',
  'operator',
]);

function wrapTok(kind: string, text: string): string {
  const safeKind = VALID_TOK_KINDS.has(kind) ? kind : 'variable';
  return `<span class="tok-${safeKind}">${escapeHtml(text)}</span>`;
}

export function renderWasmSpansToHtml(content: string, spans: HighlightSpan[]): string {
  if (!spans || spans.length === 0) return escapeHtml(content);
  const sorted = [...spans].sort((a, b) => a.startUtf16 - b.startUtf16);
  const out: string[] = [];
  let cursor = 0;
  const len = content.length;

  for (const sp of sorted) {
    const start = Math.max(cursor, Math.min(len, sp.startUtf16));
    const end = Math.max(start, Math.min(len, sp.endUtf16));
    if (start > cursor) {
      out.push(escapeHtml(content.slice(cursor, start)));
    }
    if (end > start) {
      out.push(wrapTok(sp.kind, content.slice(start, end)));
      cursor = end;
    }
  }
  if (cursor < len) {
    out.push(escapeHtml(content.slice(cursor)));
  }
  return out.join('');
}

export type PlatformSourceLang = 'cds' | 'js' | 'python' | 'yaml' | 'json' | 'sh' | 'csv';

export function detectPlatformSourceLang(fileName: string, langHint?: string): PlatformSourceLang {
  const low = (fileName || '').toLowerCase();
  const hint = (langHint || '').toLowerCase();
  if (low.endsWith('.cds') || hint === 'cds') return 'cds';
  if (
    low.endsWith('.js') ||
    low.endsWith('.mjs') ||
    low.endsWith('.cjs') ||
    low.endsWith('.ts') ||
    hint === 'js' ||
    hint === 'javascript' ||
    hint === 'ts' ||
    hint === 'typescript'
  ) {
    return 'js';
  }
  if (low.endsWith('.py') || hint === 'py' || hint === 'python') return 'python';
  if (low.endsWith('.yaml') || low.endsWith('.yml') || hint === 'yaml' || hint === 'yml') {
    return 'yaml';
  }
  if (low.endsWith('.json') || hint === 'json') return 'json';
  if (low.endsWith('.csv') || hint === 'csv') return 'csv';
  if (
    low.endsWith('.sh') ||
    hint === 'sh' ||
    hint === 'bash' ||
    hint === 'shell' ||
    hint === 'console'
  ) {
    return 'sh';
  }
  return 'cds';
}

const CAP_CDS_KEYWORDS = new Set([
  'abstract', 'action', 'all', 'and', 'annotate', 'array', 'as', 'asc', 'aspect', 'association',
  'between', 'by', 'case', 'cast', 'composition', 'context', 'default', 'define', 'desc',
  'distinct', 'else', 'end', 'entity', 'enum', 'event', 'excluding', 'exists', 'extend', 'false',
  'from', 'function', 'group', 'having', 'in', 'inner', 'is', 'join', 'key', 'left', 'like',
  'limit', 'localized', 'many', 'namespace', 'not', 'null', 'of', 'offset', 'on', 'one', 'or',
  'order', 'outer', 'projection', 'redirected', 'returns', 'right', 'select', 'service', 'then',
  'to', 'true', 'type', 'union', 'using', 'view', 'virtual', 'when', 'where', 'with',
]);

const CAP_CDS_TYPES = new Set([
  'UUID', 'Boolean', 'Int16', 'Int32', 'Int64', 'Integer', 'Integer64', 'UInt8', 'Decimal',
  'Double', 'Date', 'Time', 'DateTime', 'Timestamp', 'String', 'Binary', 'LargeString',
  'LargeBinary', 'Association', 'Composition', 'cuid', 'managed', 'temporal', 'Currency',
  'Country', 'Language',
]);

const JS_KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default',
  'delete', 'do', 'else', 'export', 'extends', 'false', 'finally', 'for', 'from', 'function', 'if',
  'import', 'in', 'instanceof', 'let', 'new', 'null', 'of', 'return', 'static', 'super', 'switch',
  'this', 'throw', 'true', 'try', 'typeof', 'undefined', 'var', 'void', 'while', 'yield',
]);

const PYTHON_KEYWORDS = new Set([
  'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'case', 'class',
  'continue', 'def', 'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global', 'if',
  'import', 'in', 'is', 'lambda', 'match', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return',
  'try', 'while', 'with', 'yield',
]);

const PYTHON_BUILTINS = new Set([
  'abs', 'all', 'any', 'bool', 'bytes', 'dict', 'enumerate', 'filter', 'float', 'int',
  'isinstance', 'len', 'list', 'map', 'max', 'min', 'open', 'print', 'range', 'round', 'set',
  'sorted', 'str', 'sum', 'tuple', 'type', 'zip',
]);

const CLI_COMMANDS = new Set([
  'btp', 'cf', 'cds', 'mbt', 'curl', 'jq', 'kubectl', 'hana-cli', 'aem',
  'npm', 'npx', 'node', 'python', 'python3', 'pip',
  'echo', 'export', 'set', 'env', 'cat', 'ls', 'cd', 'pwd', 'grep', 'clear',
]);

function readQuoted(content: string, start: number, quote: string): number {
  const len = content.length;
  let j = start + 1;
  while (j < len && content[j] !== '\n') {
    if (content[j] === '\\' && j + 1 < len) {
      j += 2;
      continue;
    }
    if (content[j] === quote) {
      j++;
      break;
    }
    j++;
  }
  return j;
}

function readNumber(content: string, start: number): number {
  const len = content.length;
  let j = start + 1;
  while (j < len && /[0-9._eE+-]/.test(content[j])) {
    if ((content[j] === '+' || content[j] === '-') && !/[eE]/.test(content[j - 1] || '')) break;
    if (content[j] === '.' && !/[0-9]/.test(content[j + 1] || '')) break;
    j++;
  }
  return j;
}

function highlightCapCds(content: string): string {
  const out: string[] = [];
  const len = content.length;
  let i = 0;
  let prevKw = '';

  while (i < len) {
    const ch = content[i];
    if (ch === '\n' || ch === ' ' || ch === '\t' || ch === '\r') {
      let j = i + 1;
      while (j < len && /[\s]/.test(content[j])) j++;
      out.push(content.slice(i, j));
      i = j;
      continue;
    }
    if (ch === '/' && content[i + 1] === '/') {
      let j = i + 2;
      while (j < len && content[j] !== '\n') j++;
      out.push(wrapTok('comment', content.slice(i, j)));
      i = j;
      continue;
    }
    if (ch === '/' && content[i + 1] === '*') {
      const end = content.indexOf('*/', i + 2);
      const j = end === -1 ? len : end + 2;
      out.push(wrapTok('comment', content.slice(i, j)));
      i = j;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const j = readQuoted(content, i, ch);
      out.push(wrapTok('string', content.slice(i, j)));
      i = j;
      prevKw = '';
      continue;
    }
    if (ch === '@') {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_.$]/.test(content[j])) j++;
      out.push(wrapTok('annotation', content.slice(i, j)));
      i = j;
      prevKw = '';
      continue;
    }
    if (ch === '$') {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_]/.test(content[j])) j++;
      out.push(wrapTok('variable_special', content.slice(i, j)));
      i = j;
      prevKw = '';
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const j = readNumber(content, i);
      out.push(wrapTok('number', content.slice(i, j)));
      i = j;
      prevKw = '';
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_]/.test(content[j])) j++;
      const word = content.slice(i, j);
      const low = word.toLowerCase();
      if (CAP_CDS_TYPES.has(word)) {
        out.push(wrapTok('type', word));
        prevKw = '';
      } else if (CAP_CDS_KEYWORDS.has(low)) {
        out.push(wrapTok('keyword', word));
        prevKw = low;
      } else if (
        prevKw === 'entity' ||
        prevKw === 'service' ||
        prevKw === 'aspect' ||
        prevKw === 'action' ||
        prevKw === 'function' ||
        prevKw === 'type'
      ) {
        out.push(wrapTok('definition', word));
        prevKw = '';
      } else if (content[j] === '(') {
        out.push(wrapTok('function', word));
        prevKw = '';
      } else {
        out.push(wrapTok('variable', word));
        prevKw = '';
      }
      i = j;
      continue;
    }
    if (/[=<>:;,.\-+*(){}[\]]/.test(ch)) {
      out.push(wrapTok('operator', ch));
      i++;
      if (ch !== ':') prevKw = '';
      continue;
    }
    out.push(escapeHtml(ch));
    i++;
  }
  return out.join('');
}

function highlightJs(content: string): string {
  const out: string[] = [];
  const len = content.length;
  let i = 0;
  let prevKw = '';

  while (i < len) {
    const ch = content[i];
    if (ch === '\n' || ch === ' ' || ch === '\t' || ch === '\r') {
      let j = i + 1;
      while (j < len && /[\s]/.test(content[j])) j++;
      out.push(content.slice(i, j));
      i = j;
      continue;
    }
    if (ch === '/' && content[i + 1] === '/') {
      let j = i + 2;
      while (j < len && content[j] !== '\n') j++;
      out.push(wrapTok('comment', content.slice(i, j)));
      i = j;
      continue;
    }
    if (ch === '/' && content[i + 1] === '*') {
      const end = content.indexOf('*/', i + 2);
      const j = end === -1 ? len : end + 2;
      out.push(wrapTok('comment', content.slice(i, j)));
      i = j;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const j = readQuoted(content, i, ch);
      out.push(wrapTok('string', content.slice(i, j)));
      i = j;
      prevKw = '';
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const j = readNumber(content, i);
      out.push(wrapTok('number', content.slice(i, j)));
      i = j;
      prevKw = '';
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_$]/.test(content[j])) j++;
      const word = content.slice(i, j);
      if (JS_KEYWORDS.has(word)) {
        out.push(wrapTok('keyword', word));
        prevKw = word;
      } else if (prevKw === 'function' || prevKw === 'class') {
        out.push(wrapTok('definition', word));
        prevKw = '';
      } else if (content[j] === '(') {
        out.push(wrapTok('function', word));
        prevKw = '';
      } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word)) {
        out.push(wrapTok('type', word));
        prevKw = '';
      } else {
        out.push(wrapTok('variable', word));
        prevKw = '';
      }
      i = j;
      continue;
    }
    if (/[=<>!?:;,.\-+*/%&|^~(){}[\]]/.test(ch)) {
      out.push(wrapTok('operator', ch));
      i++;
      prevKw = '';
      continue;
    }
    out.push(escapeHtml(ch));
    i++;
  }
  return out.join('');
}

function highlightPython(content: string): string {
  const out: string[] = [];
  const len = content.length;
  let i = 0;
  let prevKw = '';

  while (i < len) {
    const ch = content[i];
    if (ch === '\n' || ch === ' ' || ch === '\t' || ch === '\r') {
      let j = i + 1;
      while (j < len && /[\s]/.test(content[j])) j++;
      out.push(content.slice(i, j));
      i = j;
      continue;
    }
    if (ch === '#') {
      let j = i + 1;
      while (j < len && content[j] !== '\n') j++;
      out.push(wrapTok('comment', content.slice(i, j)));
      i = j;
      continue;
    }
    // Decorators `@app.route`
    if (ch === '@' && /[A-Za-z_]/.test(content[i + 1] || '')) {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_.]/.test(content[j])) j++;
      out.push(wrapTok('annotation', content.slice(i, j)));
      i = j;
      prevKw = '';
      continue;
    }
    // String prefixes f"...", r"...", b"...", triple-quoted strings
    const prefixMatch =
      /[fFrRbBuU]/.test(ch) &&
      (content[i + 1] === '"' || content[i + 1] === "'");
    if (ch === '"' || ch === "'" || prefixMatch) {
      const qIdx = prefixMatch ? i + 1 : i;
      const q = content[qIdx];
      if (content.slice(qIdx, qIdx + 3) === q.repeat(3)) {
        const end = content.indexOf(q.repeat(3), qIdx + 3);
        const j = end === -1 ? len : end + 3;
        out.push(wrapTok('string', content.slice(i, j)));
        i = j;
      } else {
        const j = readQuoted(content, qIdx, q);
        out.push(wrapTok('string', content.slice(i, j)));
        i = j;
      }
      prevKw = '';
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const j = readNumber(content, i);
      out.push(wrapTok('number', content.slice(i, j)));
      i = j;
      prevKw = '';
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_]/.test(content[j])) j++;
      const word = content.slice(i, j);
      if (PYTHON_KEYWORDS.has(word)) {
        out.push(wrapTok('keyword', word));
        prevKw = word;
      } else if (prevKw === 'def' || prevKw === 'class') {
        out.push(wrapTok('definition', word));
        prevKw = '';
      } else if (PYTHON_BUILTINS.has(word) || content[j] === '(') {
        out.push(wrapTok('function', word));
        prevKw = '';
      } else if (word === 'self' || word === 'cls') {
        out.push(wrapTok('variable_special', word));
        prevKw = '';
      } else {
        out.push(wrapTok('variable', word));
        prevKw = '';
      }
      i = j;
      continue;
    }
    if (/[=<>!?:;,.\-+*/%&|^~(){}[\]@]/.test(ch)) {
      out.push(wrapTok('operator', ch));
      i++;
      prevKw = '';
      continue;
    }
    out.push(escapeHtml(ch));
    i++;
  }
  return out.join('');
}

function highlightYaml(content: string): string {
  const lines = content.split('\n');
  return lines
    .map((line) => {
      if (!line) return '';
      const commentOnly = line.match(/^(\s*)(#.*)$/);
      if (commentOnly) {
        return commentOnly[1] + wrapTok('comment', commentOnly[2]);
      }
      const keyVal = line.match(/^(\s*(?:-\s+)?)([A-Za-z0-9_.\-/]+)(:)(\s*)(.*)$/);
      if (keyVal) {
        const [, indent, key, colon, space, rest] = keyVal;
        const indentHtml = indent.replace('-', wrapTok('operator', '-'));
        return (
          indentHtml +
          wrapTok('definition', key) +
          wrapTok('operator', colon) +
          space +
          highlightYamlValue(rest)
        );
      }
      const listItem = line.match(/^(\s*)(-)(\s+)(.*)$/);
      if (listItem) {
        const [, indent, dash, space, rest] = listItem;
        return indent + wrapTok('operator', dash) + space + highlightYamlValue(rest);
      }
      return highlightYamlValue(line);
    })
    .join('\n');
}

function highlightYamlValue(val: string): string {
  if (!val) return '';
  let commentIdx = -1;
  let inQuote: string | null = null;
  for (let i = 0; i < val.length; i++) {
    const ch = val[i];
    if (inQuote) {
      if (ch === '\\') {
        i++;
      } else if (ch === inQuote) {
        inQuote = null;
      }
    } else if (ch === '"' || ch === "'") {
      inQuote = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(val[i - 1]))) {
      commentIdx = i;
      break;
    }
  }
  const main = commentIdx === -1 ? val : val.slice(0, commentIdx);
  const comment = commentIdx === -1 ? '' : wrapTok('comment', val.slice(commentIdx));
  const trimmed = main.trim();
  const lead = main.slice(0, main.indexOf(trimmed));
  const trail = main.slice(main.indexOf(trimmed) + trimmed.length);

  if (!trimmed) return escapeHtml(main) + comment;
  if (/^(true|false|null|~)$/i.test(trimmed)) {
    return lead + wrapTok('keyword', trimmed) + trail + comment;
  }
  if (/^-?[0-9]+(?:\.[0-9]+)?$/.test(trimmed)) {
    return lead + wrapTok('number', trimmed) + trail + comment;
  }
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return lead + wrapTok('string', trimmed) + trail + comment;
  }
  if (/^\$\{[^}]+\}$/.test(trimmed)) {
    return lead + wrapTok('variable_special', trimmed) + trail + comment;
  }
  return lead + wrapTok('string', trimmed) + trail + comment;
}

function highlightJson(content: string): string {
  const out: string[] = [];
  const len = content.length;
  let i = 0;
  while (i < len) {
    const ch = content[i];
    if (ch === '\n' || ch === ' ' || ch === '\t' || ch === '\r') {
      let j = i + 1;
      while (j < len && /[\s]/.test(content[j])) j++;
      out.push(content.slice(i, j));
      i = j;
      continue;
    }
    if (ch === '"') {
      const j = readQuoted(content, i, '"');
      const rest = content.slice(j).match(/^\s*:/);
      out.push(wrapTok(rest ? 'definition' : 'string', content.slice(i, j)));
      i = j;
      continue;
    }
    if (/[0-9-]/.test(ch) && /[0-9]/.test(ch === '-' ? content[i + 1] || '' : ch)) {
      const j = readNumber(content, i);
      out.push(wrapTok('number', content.slice(i, j)));
      i = j;
      continue;
    }
    if (/[a-z]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[a-z]/.test(content[j])) j++;
      const word = content.slice(i, j);
      if (word === 'true' || word === 'false' || word === 'null') {
        out.push(wrapTok('keyword', word));
      } else {
        out.push(wrapTok('variable', word));
      }
      i = j;
      continue;
    }
    if (/[{}[\]:,]/.test(ch)) {
      out.push(wrapTok('operator', ch));
      i++;
      continue;
    }
    out.push(escapeHtml(ch));
    i++;
  }
  return out.join('');
}

function highlightShell(content: string): string {
  const out: string[] = [];
  const len = content.length;
  let i = 0;
  while (i < len) {
    const ch = content[i];
    if (ch === '\n' || ch === ' ' || ch === '\t' || ch === '\r') {
      let j = i + 1;
      while (j < len && /[\s]/.test(content[j])) j++;
      out.push(content.slice(i, j));
      i = j;
      continue;
    }
    if (ch === '#') {
      let j = i + 1;
      while (j < len && content[j] !== '\n') j++;
      out.push(wrapTok('comment', content.slice(i, j)));
      i = j;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const j = readQuoted(content, i, ch);
      out.push(wrapTok('string', content.slice(i, j)));
      i = j;
      continue;
    }
    if (ch === '$') {
      let j = i + 1;
      if (content[j] === '{') {
        const end = content.indexOf('}', j + 1);
        j = end === -1 ? len : end + 1;
      } else {
        while (j < len && /[A-Za-z0-9_]/.test(content[j])) j++;
      }
      out.push(wrapTok('variable_special', content.slice(i, j)));
      i = j;
      continue;
    }
    if (ch === '-' && /[A-Za-z0-9-]/.test(content[i + 1] || '')) {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_-]/.test(content[j])) j++;
      out.push(wrapTok('annotation', content.slice(i, j)));
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_./:-]/.test(content[j])) j++;
      const word = content.slice(i, j);
      if (CLI_COMMANDS.has(word)) {
        out.push(wrapTok('keyword', word));
      } else {
        out.push(wrapTok('variable', word));
      }
      i = j;
      continue;
    }
    if (/[|&;<>()=]/.test(ch)) {
      out.push(wrapTok('operator', ch));
      i++;
      continue;
    }
    out.push(escapeHtml(ch));
    i++;
  }
  return out.join('');
}

function highlightCsv(content: string): string {
  const lines = content.split('\n');
  return lines
    .map((line, idx) => {
      if (!line) return '';
      const delim = line.includes(';') && !line.includes(',') ? ';' : ',';
      const parts = line.split(delim);
      return parts
        .map((cell) => {
          if (idx === 0) return wrapTok('definition', cell);
          if (/^\s*-?[0-9]+(?:\.[0-9]+)?\s*$/.test(cell)) return wrapTok('number', cell);
          return wrapTok('string', cell);
        })
        .join(wrapTok('operator', delim));
    })
    .join('\n');
}

export function highlightPlatformSourceToHtml(
  fileName: string,
  content: string,
  langHint?: string,
): string {
  const lang = detectPlatformSourceLang(fileName, langHint);
  switch (lang) {
    case 'cds':
      return highlightCapCds(content);
    case 'js':
      return highlightJs(content);
    case 'python':
      return highlightPython(content);
    case 'yaml':
      return highlightYaml(content);
    case 'json':
      return highlightJson(content);
    case 'sh':
      return highlightShell(content);
    case 'csv':
      return highlightCsv(content);
    default:
      return escapeHtml(content);
  }
}

export function parseHttpRequestString(raw: string, fallbackPath = '/odata/v4/catalog/Books'): ParsedHttpRequest {
  const trimmed = (raw || '').trim();
  if (!trimmed) return { method: 'GET', path: fallbackPath };
  const match = trimmed.match(/^(GET|POST|PATCH|PUT|DELETE)\s+(.+)$/i);
  if (match) {
    return { method: match[1].toUpperCase(), path: match[2].trim() };
  }
  return { method: 'GET', path: trimmed };
}

function buildPersonaContext(persona: string): { user: string; roles: string[] } {
  const p = (persona || 'admin').trim().toLowerCase();
  if (p === 'anonymous') {
    return { user: 'anonymous', roles: [] };
  }
  if (p === 'viewer') {
    return { user: 'viewer@sap.example', roles: ['viewer', 'authenticated-user'] };
  }
  if (p === 'admin') {
    return { user: 'admin@sap.example', roles: ['admin', 'authenticated-user'] };
  }
  return { user: `${p}@sap.example`, roles: [p, 'authenticated-user'] };
}

function inferDefaultCapPath(files: PlatformPlaygroundFile[]): string {
  for (const f of files) {
    if (!f.name.toLowerCase().endsWith('.cds')) continue;
    const svcMatch = f.content.match(/\bservice\s+([A-Za-z_][A-Za-z0-9_]*)/);
    const entMatch = f.content.match(/\bentity\s+([A-Za-z_][A-Za-z0-9_]*)/);
    if (svcMatch && entMatch) {
      const svcSlug = svcMatch[1].replace(/Service$/i, '').toLowerCase();
      return `/odata/v4/${svcSlug}/${entMatch[1]}`;
    }
  }
  return '/odata/v4/catalog/Books';
}

function inferDefaultRoutePath(files: PlatformPlaygroundFile[]): string {
  for (const f of files) {
    if (f.name.toLowerCase().endsWith('xs-app.json')) {
      try {
        const parsed = JSON.parse(f.content);
        const firstSource: string | undefined = parsed?.routes?.[0]?.source;
        if (typeof firstSource === 'string') {
          const cleaned = firstSource
            .replace(/^\^/, '')
            .replace(/\(\.\*\)\$?$/, '')
            .replace(/\$$/, '');
          if (cleaned.startsWith('/')) {
            return cleaned.endsWith('/') ? `${cleaned}Books` : cleaned;
          }
        }
      } catch {
        // ignore invalid JSON while editing
      }
    }
  }
  return '/api/catalog/Books';
}

function inferDefaultCommands(files: PlatformPlaygroundFile[], attrCommand: string): string {
  if (attrCommand.trim()) return attrCommand.trim();
  const sh = files.find((f) => f.name.toLowerCase().endsWith('.sh') || f.lang === 'sh' || f.lang === 'bash');
  if (sh) {
    const firstCmd = sh.content
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.length > 0 && !l.startsWith('#'));
    if (firstCmd) return firstCmd;
  }
  return 'cf apps';
}

function renderObjectTable(rows: Record<string, unknown>[]): string {
  if (!Array.isArray(rows) || rows.length === 0) return '';
  const cols = Array.from(
    rows.reduce((set, row) => {
      if (row && typeof row === 'object') {
        Object.keys(row).forEach((k) => set.add(k));
      }
      return set;
    }, new Set<string>()),
  );
  if (cols.length === 0) return '';
  const ths = cols.map((c) => `<th>${escapeHtml(c)}</th>`).join('');
  const trs = rows
    .map((r) => {
      const tds = cols
        .map((c) => {
          const val = (r as Record<string, unknown>)[c];
          const text =
            val === null || val === undefined
              ? ''
              : typeof val === 'object'
                ? JSON.stringify(val)
                : String(val);
          return `<td>${escapeHtml(text)}</td>`;
        })
        .join('');
      return `<tr>${tds}</tr>`;
    })
    .join('');
  return `<div class="tut-platform-pg__table-wrap"><table class="tut-platform-pg__table"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`;
}

function renderDiagnostics(diagnostics: any[]): string {
  if (!Array.isArray(diagnostics) || diagnostics.length === 0) return '';
  return diagnostics
    .map((d) => {
      const sev = String(d.severity || 'error').toLowerCase();
      const cls = sev === 'warning' || sev === 'warn' ? 'is-warn' : 'is-error';
      const loc = d.file ? `${d.file}${d.line ? `:${d.line}` : ''}${d.column ? `:${d.column}` : ''} — ` : '';
      const code = d.code ? `[${escapeHtml(String(d.code))}] ` : '';
      return `<div class="tut-platform-pg__diag ${cls}">${code}${escapeHtml(loc)}${escapeHtml(String(d.message || ''))}</div>`;
    })
    .join('');
}

function renderConsoleEntries(entries: any[]): string {
  if (!Array.isArray(entries) || entries.length === 0) return '';
  return entries
    .map((entry) => {
      const parts: string[] = [];
      const level = String(entry.level || 'info').toLowerCase();
      if (entry.text !== undefined && entry.text !== '') {
        const cls =
          level === 'error'
            ? 'tut-platform-pg__diag is-error'
            : level === 'warn' || level === 'warning'
              ? 'tut-platform-pg__diag is-warn'
              : 'tut-platform-pg__console-text';
        parts.push(`<pre class="${cls}">${escapeHtml(String(entry.text))}</pre>`);
      }
      if (entry.data !== undefined && entry.data !== null) {
        if (
          Array.isArray(entry.data) &&
          entry.data.length > 0 &&
          typeof entry.data[0] === 'object' &&
          entry.data[0] !== null
        ) {
          parts.push(renderObjectTable(entry.data));
        } else {
          parts.push(
            `<pre class="tut-platform-pg__json">${escapeHtml(JSON.stringify(entry.data, null, 2))}</pre>`,
          );
        }
      }
      return parts.join('');
    })
    .join('');
}

function renderHttpResponse(response: any): string {
  if (!response) return '';
  const status = Number(response.status ?? 200);
  const ok = status >= 200 && status < 400;
  const parts: string[] = [
    `<div class="tut-platform-pg__status-row"><span class="tut-platform-pg__status ${ok ? 'is-ok' : 'is-err'}">HTTP ${escapeHtml(String(status))}</span></div>`,
  ];

  const json = response.json;
  if (json && typeof json === 'object' && Array.isArray(json.value) && json.value.length > 0 && typeof json.value[0] === 'object') {
    parts.push(renderObjectTable(json.value));
    parts.push(
      `<details class="tut-platform-pg__details"><summary>Raw OData JSON (${json.value.length} items)</summary><pre class="tut-platform-pg__json">${escapeHtml(JSON.stringify(json, null, 2))}</pre></details>`,
    );
  } else if (json !== undefined && json !== null) {
    parts.push(
      `<pre class="tut-platform-pg__json">${escapeHtml(JSON.stringify(json, null, 2))}</pre>`,
    );
  } else if (typeof response.body === 'string' && response.body.length > 0) {
    parts.push(`<pre class="tut-platform-pg__console-text">${escapeHtml(response.body)}</pre>`);
  }
  return parts.join('');
}

function renderCodePanel(label: string, code: string, open = false): string {
  if (!code) return '';
  return `<details class="tut-platform-pg__details"${open ? ' open' : ''}><summary>${escapeHtml(label)}</summary><pre class="tut-platform-pg__json">${escapeHtml(code)}</pre></details>`;
}

function renderMeshHopTrace(trace: any): string {
  const hops = trace?.hops;
  if (!Array.isArray(hops) || hops.length === 0) return '';
  const cards = hops
    .map((h: any, idx: number) => {
      const statusText = String(h.status ?? 'OK');
      const isErr =
        /^(4\d\d|5\d\d|fail|error|denied|forbidden|unauthorized)/i.test(statusText);
      const arrow = idx > 0 ? '<div class="tut-platform-pg__hop-arrow" aria-hidden="true">→</div>' : '';
      return `${arrow}<div class="tut-platform-pg__hop ${isErr ? 'is-err' : 'is-ok'}">
        <div class="tut-platform-pg__hop-top">
          <span class="tut-platform-pg__hop-seq">#${escapeHtml(String(h.seq ?? idx + 1))}</span>
          <span class="tut-platform-pg__hop-comp">${escapeHtml(String(h.component || 'Node'))}</span>
          ${h.runtime ? `<span class="tut-platform-pg__hop-runtime">${escapeHtml(String(h.runtime))}</span>` : ''}
          <span class="tut-platform-pg__hop-status ${isErr ? 'is-err' : 'is-ok'}">${escapeHtml(statusText)}</span>
        </div>
        <div class="tut-platform-pg__hop-action">${escapeHtml(String(h.action || ''))}${h.target ? ` <code>${escapeHtml(String(h.target))}</code>` : ''}</div>
        ${h.detail ? `<div class="tut-platform-pg__hop-detail">${escapeHtml(String(h.detail))}</div>` : ''}
      </div>`;
    })
    .join('');
  return `<div class="tut-platform-pg__label">Platform Mesh Hop Trace (${hops.length} hops)</div><div class="tut-platform-pg__hops">${cards}</div>`;
}

function renderCapRunOutput(res: any): string {
  const parts: string[] = [];
  parts.push(renderDiagnostics(res.diagnostics));
  if (res.response) parts.push(renderHttpResponse(res.response));
  parts.push(renderConsoleEntries(res.console));
  if (Array.isArray(res.entities) && res.entities.length > 0) {
    parts.push(
      `<div class="tut-platform-pg__meta">Entities: ${res.entities.map((e: string) => `<code>${escapeHtml(e)}</code>`).join(', ')}${typeof res.fuelUsed === 'number' ? ` · ${res.fuelUsed} VM steps` : ''}</div>`,
    );
  }
  const html = parts.filter(Boolean).join('');
  return html || `<div class="tut-platform-pg__muted">Executed (${res.fuelUsed ?? 0} VM steps).</div>`;
}

function renderCapCompileOutput(res: any): string {
  const parts: string[] = [];
  parts.push(renderDiagnostics(res.diagnostics));
  const summaryBits: string[] = [];
  if (Array.isArray(res.services) && res.services.length > 0) {
    summaryBits.push(
      `Services: ${res.services.map((s: string) => `<code>${escapeHtml(s)}</code>`).join(', ')}`,
    );
  }
  if (Array.isArray(res.entities) && res.entities.length > 0) {
    summaryBits.push(
      `Entities: ${res.entities.map((e: string) => `<code>${escapeHtml(e)}</code>`).join(', ')}`,
    );
  }
  if (summaryBits.length > 0) {
    parts.push(`<div class="tut-platform-pg__meta">${summaryBits.join(' · ')}</div>`);
  }
  if (res.ddl?.sqlite) parts.push(renderCodePanel('SQLite DDL', String(res.ddl.sqlite), true));
  if (res.ddl?.hana) parts.push(renderCodePanel('SAP HANA Cloud DDL', String(res.ddl.hana), false));
  if (res.edmx) parts.push(renderCodePanel('OData V4 EDMX ($metadata)', String(res.edmx), false));
  if (res.csn) {
    const csnStr = typeof res.csn === 'string' ? res.csn : JSON.stringify(res.csn, null, 2);
    parts.push(renderCodePanel('Compiled CSN (JSON)', csnStr, false));
  }
  return parts.filter(Boolean).join('') || '<div class="tut-platform-pg__muted">CDS compilation completed.</div>';
}

function renderPythonOutput(res: any): string {
  const parts: string[] = [];
  parts.push(renderDiagnostics(res.diagnostics));
  if (res.error) {
    parts.push(`<div class="tut-platform-pg__diag is-error">${escapeHtml(String(res.error))}</div>`);
  }
  parts.push(renderConsoleEntries(res.console));
  if (typeof res.fuelUsed === 'number') {
    parts.push(`<div class="tut-platform-pg__meta">Python WASM executed (${res.fuelUsed} VM steps).</div>`);
  }
  return parts.filter(Boolean).join('') || '<div class="tut-platform-pg__muted">Executed with no output.</div>';
}

function renderPlatformSimOutput(res: any): string {
  const parts: string[] = [];
  parts.push(renderDiagnostics(res.diagnostics));
  parts.push(renderConsoleEntries(res.console));
  if (res.routeTrace) {
    parts.push(
      renderCodePanel(
        'AppRouter Route Trace',
        typeof res.routeTrace === 'string' ? res.routeTrace : JSON.stringify(res.routeTrace, null, 2),
        true,
      ),
    );
  }
  if (res.jwt) {
    parts.push(
      renderCodePanel(
        'XSUAA JWT Claims',
        typeof res.jwt === 'string' ? res.jwt : JSON.stringify(res.jwt, null, 2),
        false,
      ),
    );
  }
  if (res.mtaGraph) {
    parts.push(
      renderCodePanel(
        'MTA Dependency Graph (mta.yaml)',
        typeof res.mtaGraph === 'string' ? res.mtaGraph : JSON.stringify(res.mtaGraph, null, 2),
        true,
      ),
    );
  }
  if (res.vcapServices) {
    parts.push(
      renderCodePanel(
        'VCAP_SERVICES Binding Descriptor',
        typeof res.vcapServices === 'string'
          ? res.vcapServices
          : JSON.stringify(res.vcapServices, null, 2),
        !res.routeTrace && !res.mtaGraph,
      ),
    );
  }
  if (res.topology) {
    parts.push(
      renderCodePanel(
        'SAP Business AI Platform Topology',
        typeof res.topology === 'string' ? res.topology : JSON.stringify(res.topology, null, 2),
        false,
      ),
    );
  }
  return (
    parts.filter(Boolean).join('') ||
    '<div class="tut-platform-pg__muted">SAP Business AI Platform simulation completed.</div>'
  );
}

function renderMeshOutput(res: any): string {
  const parts: string[] = [];
  parts.push(renderDiagnostics(res.diagnostics));
  parts.push(renderMeshHopTrace(res.trace));
  if (res.response) parts.push(renderHttpResponse(res.response));
  parts.push(renderConsoleEntries(res.console));
  if (typeof res.fuelUsed === 'number') {
    parts.push(`<div class="tut-platform-pg__meta">Platform Mesh executed (${res.fuelUsed} VM steps).</div>`);
  }
  return parts.filter(Boolean).join('') || '<div class="tut-platform-pg__muted">Mesh request completed.</div>';
}

const RUNTIME_BADGES: Record<PlatformRuntime, { label: string; cls: string }> = {
  cap: { label: 'CAP', cls: 'tut-platform-pg__badge--cap' },
  python: { label: 'Python', cls: 'tut-platform-pg__badge--python' },
  platform: { label: 'SAP Business AI Platform', cls: 'tut-platform-pg__badge--platform' },
  mesh: { label: 'Platform Mesh', cls: 'tut-platform-pg__badge--mesh' },
};

function createPersonaSelect(initialPersona: string): HTMLSelectElement {
  const sel = document.createElement('select');
  sel.className = 'tut-platform-pg__select';
  sel.setAttribute('aria-label', 'Security persona');
  const defaults = ['admin', 'viewer', 'anonymous'];
  const normalized = (initialPersona || 'admin').trim().toLowerCase();
  const options = defaults.includes(normalized) ? defaults : [normalized, ...defaults];
  for (const p of options) {
    const opt = document.createElement('option');
    opt.value = p;
    opt.textContent = `Persona: ${p}`;
    if (p === normalized) opt.selected = true;
    sel.appendChild(opt);
  }
  return sel;
}

function createMethodSelect(initialMethod: string): HTMLSelectElement {
  const sel = document.createElement('select');
  sel.className = 'tut-platform-pg__select tut-platform-pg__select--method';
  sel.setAttribute('aria-label', 'HTTP method');
  for (const m of ['GET', 'POST', 'PATCH', 'PUT', 'DELETE']) {
    const opt = document.createElement('option');
    opt.value = m;
    opt.textContent = m;
    if (m === initialMethod.toUpperCase()) opt.selected = true;
    sel.appendChild(opt);
  }
  return sel;
}

// ---------------------------------------------------------------------------
// Notebook (`mode="notebook"`) helpers & interactive cell-stack renderer
// ---------------------------------------------------------------------------

function normalizeNewlines(s: string): string {
  return (s || '').replace(/\r\n?/g, '\n');
}

function isIpynbFile(f: PlatformPlaygroundFile): boolean {
  const low = (f.name || '').toLowerCase();
  const lang = (f.lang || '').toLowerCase();
  return low.endsWith('.ipynb') || lang === 'ipynb' || lang === 'notebook';
}

function isPythonFile(f: PlatformPlaygroundFile): boolean {
  const low = (f.name || '').toLowerCase();
  const lang = (f.lang || '').toLowerCase();
  return low.endsWith('.py') || lang === 'py' || lang === 'python';
}

function isMarkdownFile(f: PlatformPlaygroundFile): boolean {
  const low = (f.name || '').toLowerCase();
  const lang = (f.lang || '').toLowerCase();
  return low.endsWith('.md') || lang === 'md' || lang === 'markdown';
}

function splitPercentFormatCells(content: string): NotebookCellInput[] {
  const lines = normalizeNewlines(content).split('\n');
  const cells: NotebookCellInput[] = [];
  let currentKind: 'code' | 'markdown' = 'code';
  let currentLines: string[] = [];
  let seenMarker = false;

  const flush = () => {
    const raw = currentLines.join('\n').replace(/\n+$/, '');
    if (!seenMarker && raw.trim().length === 0) {
      currentLines = [];
      return;
    }
    if (raw.trim().length === 0 && cells.length === 0 && !seenMarker) {
      currentLines = [];
      return;
    }
    const source =
      currentKind === 'markdown'
        ? raw
            .split('\n')
            .map((l) => l.replace(/^[ \t]*#[ \t]?/, ''))
            .join('\n')
            .trim()
        : raw.replace(/^\n+/, '');
    if (source.length > 0 || seenMarker) {
      cells.push({
        id: `cell-${cells.length + 1}`,
        kind: currentKind,
        source,
      });
    }
    currentLines = [];
  };

  for (const line of lines) {
    const m = line.match(/^[ \t]*# %%(.*)$/);
    if (m) {
      if (currentLines.length > 0) {
        flush();
      }
      seenMarker = true;
      const meta = (m[1] || '').trim();
      if (/^\[(?:markdown|md)\]/i.test(meta) || /^(?:markdown|md)\b/i.test(meta)) {
        currentKind = 'markdown';
        const rest = meta
          .replace(/^\[(?:markdown|md)\]/i, '')
          .replace(/^(?:markdown|md)\b/i, '')
          .trim();
        if (rest) currentLines.push(rest);
      } else {
        currentKind = 'code';
        const title = meta.replace(/^\[code\]/i, '').trim();
        if (title) currentLines.push(`# ${title}`);
      }
      continue;
    }
    currentLines.push(line);
  }
  if (currentLines.length > 0) {
    flush();
  }
  return cells;
}

export function parseNotebookCells(files: PlatformPlaygroundFile[]): NotebookCellInput[] {
  // 1. Explicit .ipynb JSON file
  const ipynbFile = files.find(isIpynbFile);
  if (ipynbFile) {
    try {
      const parsed = JSON.parse(ipynbFile.content);
      if (parsed && Array.isArray(parsed.cells) && parsed.cells.length > 0) {
        const out: NotebookCellInput[] = [];
        for (let i = 0; i < parsed.cells.length; i++) {
          const c = parsed.cells[i];
          if (!c || typeof c !== 'object') continue;
          const cellType = String(c.cell_type || 'code').toLowerCase();
          if (cellType !== 'code' && cellType !== 'markdown') continue;
          const rawSrc = Array.isArray(c.source)
            ? c.source.join('')
            : typeof c.source === 'string'
              ? c.source
              : '';
          const source = normalizeNewlines(rawSrc).replace(/\n$/, '');
          const id =
            typeof c.id === 'string' && c.id.trim() ? c.id.trim() : `cell-${out.length + 1}`;
          out.push({ id, kind: cellType === 'markdown' ? 'markdown' : 'code', source });
        }
        if (out.length > 0) return out;
      }
    } catch {
      // Fall through to percent / multi-fence parsing
    }
  }

  // 2. Python file with `# %%` cell markers
  const percentFile = files.find(
    (f) => isPythonFile(f) && /^[ \t]*# %%(?:[ \t]|$)/m.test(normalizeNewlines(f.content)),
  );
  if (percentFile) {
    const split = splitPercentFormatCells(percentFile.content);
    if (split.length > 0) return split;
  }

  // 3. Multi-fence Python / Markdown blocks treated as ordered notebook cells
  const cellFiles = files.filter((f) => isPythonFile(f) || isMarkdownFile(f));
  if (cellFiles.length > 0) {
    return cellFiles.map((f, idx) => ({
      id: `cell-${idx + 1}`,
      kind: isMarkdownFile(f) ? 'markdown' : 'code',
      source: normalizeNewlines(f.content).replace(/\n$/, ''),
    }));
  }

  return [{ id: 'cell-1', kind: 'code', source: '' }];
}

export function getNotebookSupportFiles(files: PlatformPlaygroundFile[]): PlatformPlaygroundFile[] {
  const hasIpynb = files.some(isIpynbFile);
  return files
    .filter((f) => {
      if (isIpynbFile(f) || isMarkdownFile(f)) return false;
      if (!hasIpynb && isPythonFile(f)) return false;
      return true;
    })
    .map((f) => ({ name: f.name, content: f.content }));
}

export function serializeNotebookToIpynb(cells: readonly NotebookCellInput[]): string {
  const ipynb = {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {
      kernelspec: {
        display_name: 'Python (SAP Business AI Platform WASM)',
        language: 'python',
        name: 'python3',
      },
    },
    cells: cells.map((c) => {
      const lines = normalizeNewlines(c.source).split('\n');
      const source = lines.map((line, i) => (i < lines.length - 1 ? `${line}\n` : line));
      return c.kind === 'markdown'
        ? { id: c.id, cell_type: 'markdown', metadata: {}, source }
        : { id: c.id, cell_type: 'code', execution_count: null, metadata: {}, outputs: [], source };
    }),
  };
  return JSON.stringify(ipynb, null, 2) + '\n';
}

export function pruneDownstreamNotebookResults(
  cells: readonly NotebookCellInput[],
  cellResults: Map<string, NotebookCellResult>,
  runUpToIndex: number,
): string[] {
  const clearedIds: string[] = [];
  for (let i = runUpToIndex + 1; i < cells.length; i++) {
    const id = cells[i].id;
    cellResults.delete(id);
    clearedIds.push(id);
  }
  return clearedIds;
}

export function renderSimpleMarkdownHtml(md: string): string {
  const lines = normalizeNewlines(md).split('\n');
  const out: string[] = [];
  let listKind: 'ul' | 'ol' | null = null;
  let inFence = false;
  let fenceLang = '';
  let fenceLines: string[] = [];

  const closeList = () => {
    if (listKind) {
      out.push(`</${listKind}>`);
      listKind = null;
    }
  };

  const flushFence = () => {
    const safeLang = fenceLang.replace(/[^A-Za-z0-9_+-]/g, '');
    const langAttr = safeLang ? ` class="language-${safeLang}"` : '';
    out.push(
      `<pre class="tut-pg-cell__md-pre"><code${langAttr}>${escapeHtml(fenceLines.join('\n'))}</code></pre>`,
    );
    inFence = false;
    fenceLang = '';
    fenceLines = [];
  };

  const applyEmphasis = (str: string): string =>
    str
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*]+)\*/g, '<em>$1</em>');

  const isSafeMarkdownHref = (href: string): boolean =>
    /^https?:\/\//i.test(href) ||
    (href.startsWith('/') && !href.startsWith('//') && !href.startsWith('/\\'));

  const formatInline = (text: string): string => {
    let s = escapeHtml(text.replace(/\u0000/g, ''));

    // Protect inline code spans with placeholders BEFORE links, bold, and italic so `*` inside code is preserved
    const codeSpans: string[] = [];
    s = s.replace(/`([^`]+)`/g, (_match, inner: string) => {
      const idx = codeSpans.push(`<code>${inner}</code>`) - 1;
      return `\u0000CODE${idx}\u0000`;
    });

    // Safe Markdown link rendering: allow only https://, http://, or relative root paths starting with /
    const linkSpans: string[] = [];
    s = s.replace(
      /\[([^\]]+)\]\(\s*([^()\s]*(?:\([^()]*\)[^()\s]*)*)\s*\)/g,
      (_match, rawLabel: string, rawHref: string) => {
        const href = rawHref.trim();
        if (!href || !isSafeMarkdownHref(href)) {
          return rawLabel;
        }
        const labelHtml = applyEmphasis(rawLabel);
        const idx =
          linkSpans.push(
            `<a href="${href}" target="_blank" rel="noopener noreferrer">${labelHtml}</a>`,
          ) - 1;
        return `\u0000LINK${idx}\u0000`;
      },
    );

    s = applyEmphasis(s);

    // Restore protected links first, then inline code spans (code spans may appear inside link labels)
    s = s.replace(/\u0000LINK(\d+)\u0000/g, (_m, i: string) => linkSpans[Number(i)] ?? '');
    s = s.replace(/\u0000CODE(\d+)\u0000/g, (_m, i: string) => codeSpans[Number(i)] ?? '');
    return s;
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();

    if (inFence) {
      if (/^[ \t]*```[ \t]*$/.test(line)) {
        flushFence();
      } else {
        fenceLines.push(rawLine);
      }
      continue;
    }

    const fenceOpen = line.match(/^[ \t]*```([A-Za-z0-9_+-]*)(?:\s.*)?$/);
    if (fenceOpen) {
      closeList();
      inFence = true;
      fenceLang = fenceOpen[1] || '';
      fenceLines = [];
      continue;
    }

    if (!line.trim()) {
      closeList();
      continue;
    }

    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      closeList();
      const level = Math.min(6, heading[1].length + 2);
      out.push(`<h${level} class="tut-pg-cell__md-h">${formatInline(heading[2])}</h${level}>`);
      continue;
    }

    const bullet = line.match(/^[ \t]*[-*]\s+(.+)$/);
    if (bullet) {
      if (listKind !== 'ul') {
        closeList();
        out.push('<ul class="tut-pg-cell__md-list">');
        listKind = 'ul';
      }
      out.push(`<li>${formatInline(bullet[1])}</li>`);
      continue;
    }

    const ordered = line.match(/^[ \t]*\d+\.\s+(.+)$/);
    if (ordered) {
      if (listKind !== 'ol') {
        closeList();
        out.push('<ol class="tut-pg-cell__md-list tut-pg-cell__md-list--ordered">');
        listKind = 'ol';
      }
      out.push(`<li>${formatInline(ordered[1])}</li>`);
      continue;
    }

    closeList();
    out.push(`<p>${formatInline(line)}</p>`);
  }

  if (inFence) flushFence();
  closeList();
  return out.join('') || '<p class="tut-platform-pg__muted">Empty markdown cell</p>';
}

export function renderNotebookTableHtml(table: NotebookTableOutput): string {
  if (!table || !Array.isArray(table.columns) || table.columns.length === 0) return '';
  const rows = Array.isArray(table.rows) ? table.rows : [];
  const total = typeof table.totalRows === 'number' ? table.totalRows : rows.length;
  const titleHtml = table.title
    ? `<span class="tut-pg-cell__df-title">${escapeHtml(String(table.title))}</span>`
    : '';
  const countText =
    total > rows.length
      ? `Showing ${rows.length} of ${total} rows × ${table.columns.length} cols`
      : `${rows.length} rows × ${table.columns.length} cols`;
  const ths = table.columns.map((c) => `<th>${escapeHtml(String(c))}</th>`).join('');
  const trs = rows
    .map((row) => {
      const cells = Array.isArray(row) ? row : [];
      const tds = table.columns
        .map((_, idx) => {
          const val = cells[idx];
          const isNum = typeof val === 'number';
          const text =
            val === null || val === undefined
              ? ''
              : typeof val === 'object'
                ? JSON.stringify(val)
                : String(val);
          return `<td${isNum ? ' class="is-num"' : ''}>${escapeHtml(text)}</td>`;
        })
        .join('');
      return `<tr>${tds}</tr>`;
    })
    .join('');

  return `<div class="tut-pg-cell__df">
    <div class="tut-pg-cell__df-meta">${titleHtml}<span class="tut-pg-cell__df-count">${escapeHtml(countText)}</span></div>
    <div class="tut-platform-pg__table-wrap"><table class="tut-platform-pg__table tut-pg-notebook__df-table"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>
  </div>`;
}

function formatChartNumber(n: number): string {
  if (!Number.isFinite(n)) return '0';
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (Math.abs(n) >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

function truncateLabel(label: string, maxLen: number): string {
  if (label.length <= maxLen) return label;
  return `${label.slice(0, Math.max(1, maxLen - 1))}…`;
}

export function renderNotebookChartSvg(chart: NotebookChartOutput): string {
  if (!chart || !Array.isArray(chart.series) || chart.series.length === 0) return '';
  const series = chart.series.map((pt) => ({
    label: String(pt?.label ?? ''),
    value: Number.isFinite(Number(pt?.value)) ? Number(pt.value) : 0,
  }));

  const width = 520;
  const height = 220;
  const padLeft = 52;
  const padRight = 18;
  const padTop = 30;
  const padBottom = chart.xLabel ? 46 : 34;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const vals = series.map((s) => s.value);
  const rawMin = Math.min(0, ...vals);
  const rawMax = Math.max(0, ...vals);
  const minVal = rawMin;
  const maxVal = rawMax === rawMin ? rawMin + 1 : rawMax;
  const span = maxVal - minVal;

  const yOf = (v: number) => padTop + plotH - ((v - minVal) / span) * plotH;
  const zeroY = yOf(0);

  const gridLines: string[] = [];
  const tickCount = 4;
  for (let t = 0; t <= tickCount; t++) {
    const val = minVal + (span * t) / tickCount;
    const y = yOf(val);
    gridLines.push(
      `<line class="tut-pg-chart__grid" x1="${padLeft}" y1="${y.toFixed(1)}" x2="${width - padRight}" y2="${y.toFixed(1)}" />` +
        `<text class="tut-pg-chart__label tut-pg-chart__label--y" x="${padLeft - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end">${escapeHtml(formatChartNumber(val))}</text>`,
    );
  }

  const maxLabelChars = series.length > 7 ? 7 : series.length > 4 ? 10 : 14;
  const isLine = String(chart.kind || 'bar').toLowerCase() === 'line';
  const shapes: string[] = [];
  const xLabels: string[] = [];

  if (isLine) {
    const pts = series.map((pt, idx) => {
      const x =
        series.length === 1
          ? padLeft + plotW / 2
          : padLeft + (plotW * idx) / (series.length - 1);
      const y = yOf(pt.value);
      return { x, y, pt };
    });
    const polylinePoints = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    if (pts.length >= 2) {
      const areaPoints =
        `${pts[0].x.toFixed(1)},${zeroY.toFixed(1)} ` +
        polylinePoints +
        ` ${pts[pts.length - 1].x.toFixed(1)},${zeroY.toFixed(1)}`;
      shapes.push(`<polygon class="tut-pg-chart__area" points="${areaPoints}" />`);
      shapes.push(`<polyline class="tut-pg-chart__line" points="${polylinePoints}" fill="none" />`);
    }
    for (const p of pts) {
      shapes.push(
        `<circle class="tut-pg-chart__dot" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.5"><title>${escapeHtml(p.pt.label)}: ${escapeHtml(String(p.pt.value))}</title></circle>`,
      );
      shapes.push(
        `<text class="tut-pg-chart__val" x="${p.x.toFixed(1)}" y="${Math.max(padTop + 9, p.y - 7).toFixed(1)}" text-anchor="middle">${escapeHtml(formatChartNumber(p.pt.value))}</text>`,
      );
      xLabels.push(
        `<text class="tut-pg-chart__label" x="${p.x.toFixed(1)}" y="${(padTop + plotH + 15).toFixed(1)}" text-anchor="middle">${escapeHtml(truncateLabel(p.pt.label, maxLabelChars))}</text>`,
      );
    }
  } else {
    const slotW = plotW / series.length;
    const barW = Math.max(8, Math.min(44, slotW * 0.62));
    for (let idx = 0; idx < series.length; idx++) {
      const pt = series[idx];
      const cx = padLeft + slotW * idx + slotW / 2;
      const x = cx - barW / 2;
      const yVal = yOf(pt.value);
      const y = Math.min(yVal, zeroY);
      const h = Math.max(1.5, Math.abs(zeroY - yVal));
      shapes.push(
        `<rect class="tut-pg-chart__bar" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="2.5"><title>${escapeHtml(pt.label)}: ${escapeHtml(String(pt.value))}</title></rect>`,
      );
      const valY = pt.value >= 0 ? Math.max(padTop + 9, y - 4) : Math.min(padTop + plotH - 2, y + h + 11);
      shapes.push(
        `<text class="tut-pg-chart__val" x="${cx.toFixed(1)}" y="${valY.toFixed(1)}" text-anchor="middle">${escapeHtml(formatChartNumber(pt.value))}</text>`,
      );
      xLabels.push(
        `<text class="tut-pg-chart__label" x="${cx.toFixed(1)}" y="${(padTop + plotH + 15).toFixed(1)}" text-anchor="middle">${escapeHtml(truncateLabel(pt.label, maxLabelChars))}</text>`,
      );
    }
  }

  const titleText = chart.title || 'Chart';
  const xAxisTitle = chart.xLabel
    ? `<text class="tut-pg-chart__axis-title" x="${(padLeft + plotW / 2).toFixed(1)}" y="${height - 6}" text-anchor="middle">${escapeHtml(chart.xLabel)}</text>`
    : '';
  const yAxisTitle = chart.yLabel
    ? `<text class="tut-pg-chart__axis-title" x="13" y="${(padTop + plotH / 2).toFixed(1)}" text-anchor="middle" transform="rotate(-90 13 ${(padTop + plotH / 2).toFixed(1)})">${escapeHtml(chart.yLabel)}</text>`
    : '';

  return `<figure class="tut-pg-chart">
    <svg class="tut-pg-chart__svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(titleText)}">
      <text class="tut-pg-chart__title" x="${padLeft}" y="18">${escapeHtml(titleText)}</text>
      ${gridLines.join('')}
      <line class="tut-pg-chart__axis" x1="${padLeft}" y1="${zeroY.toFixed(1)}" x2="${width - padRight}" y2="${zeroY.toFixed(1)}" />
      <line class="tut-pg-chart__axis" x1="${padLeft}" y1="${padTop}" x2="${padLeft}" y2="${padTop + plotH}" />
      ${shapes.join('')}
      ${xLabels.join('')}
      ${xAxisTitle}
      ${yAxisTitle}
    </svg>
  </figure>`;
}

function renderNotebookCellResultHtml(res: NotebookCellResult): string {
  const parts: string[] = [];
  if (Array.isArray(res.stdout) && res.stdout.length > 0) {
    parts.push(`<pre class="tut-pg-cell__stdout">${escapeHtml(res.stdout.join('\n'))}</pre>`);
  }
  if (typeof res.resultText === 'string' && res.resultText.length > 0) {
    parts.push(`<pre class="tut-pg-cell__result">${escapeHtml(res.resultText)}</pre>`);
  }
  if (Array.isArray(res.tables)) {
    for (const tbl of res.tables) {
      parts.push(renderNotebookTableHtml(tbl));
    }
  }
  if (Array.isArray(res.charts)) {
    for (const ch of res.charts) {
      parts.push(renderNotebookChartSvg(ch));
    }
  }
  if (res.error) {
    parts.push(`<div class="tut-platform-pg__diag is-error">${escapeHtml(String(res.error))}</div>`);
  }
  return parts.filter(Boolean).join('');
}

// ---------------------------------------------------------------------------
// Terminal (`mode="terminal"`) & REPL (`mode="repl"`) helpers
// ---------------------------------------------------------------------------

const ANSI_KIND_MAP: Record<string, string> = {
  error: 'error',
  err: 'error',
  red: 'error',
  stderr: 'error',
  warn: 'warn',
  warning: 'warn',
  yellow: 'warn',
  success: 'success',
  ok: 'success',
  green: 'success',
  info: 'info',
  cyan: 'info',
  blue: 'info',
  accent: 'info',
  dim: 'muted',
  muted: 'muted',
  gray: 'muted',
  grey: 'muted',
  bold: 'bold',
  header: 'bold',
  title: 'bold',
  prompt: 'prompt',
  cmd: 'prompt',
  command: 'prompt',
  json: 'json',
  code: 'json',
};

function renderAnsiEscapesToHtml(rawText: string): string {
  // Convert basic SGR escape codes (\x1b[...m) to safe styled spans and escape all content
  const sgrRe = /\u001b\[([0-9;]*)m/g;
  if (!sgrRe.test(rawText)) return escapeHtml(rawText);
  sgrRe.lastIndex = 0;

  const out: string[] = [];
  let cursor = 0;
  let activeCls = '';
  let match: RegExpExecArray | null;

  const emit = (chunk: string) => {
    if (!chunk) return;
    const escaped = escapeHtml(chunk);
    out.push(activeCls ? `<span class="tut-pg-terminal__ansi--${activeCls}">${escaped}</span>` : escaped);
  };

  while ((match = sgrRe.exec(rawText)) !== null) {
    emit(rawText.slice(cursor, match.index));
    const codes = (match[1] || '0').split(';').map((c) => Number(c || 0));
    for (const code of codes) {
      if (code === 0) activeCls = '';
      else if (code === 1) activeCls = 'bold';
      else if (code === 2 || code === 90) activeCls = 'muted';
      else if (code === 31 || code === 91) activeCls = 'error';
      else if (code === 32 || code === 92) activeCls = 'success';
      else if (code === 33 || code === 93) activeCls = 'warn';
      else if (code === 34 || code === 36 || code === 94 || code === 96) activeCls = 'info';
    }
    cursor = match.index + match[0].length;
  }
  emit(rawText.slice(cursor));
  return out.join('');
}

export function renderTerminalLineHtml(line: CliOutputLine): string {
  const rawKind = String(line?.ansiKind || '').trim().toLowerCase();
  const safeKind = ANSI_KIND_MAP[rawKind] || 'default';
  const body = renderAnsiEscapesToHtml(String(line?.text ?? ''));
  return `<div class="tut-pg-terminal__line tut-pg-terminal__line--${safeKind}">${body || '&nbsp;'}</div>`;
}

export function stripDuplicateTerminalEcho(
  lines: readonly CliOutputLine[],
  command: string,
): CliOutputLine[] {
  if (!Array.isArray(lines) || lines.length === 0) return [];
  const trimmed = command.trim();
  const first = lines[0];
  if (
    trimmed.length > 0 &&
    first &&
    String(first.ansiKind || '').toLowerCase() === 'cmd' &&
    typeof first.text === 'string' &&
    first.text.trim() === `$ ${trimmed}`
  ) {
    return lines.slice(1);
  }
  return [...lines];
}

export function extractTerminalStarterCommands(
  files: PlatformPlaygroundFile[],
  attrCommand: string,
  mode: 'terminal' | 'repl',
): string[] {
  const seen = new Set<string>();
  const cmds: string[] = [];
  const push = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#') || seen.has(trimmed)) return;
    seen.add(trimmed);
    cmds.push(trimmed);
  };

  if (attrCommand && attrCommand.trim()) {
    for (const line of normalizeNewlines(attrCommand).split('\n')) {
      push(line);
    }
  }

  for (const f of files) {
    const low = (f.name || '').toLowerCase();
    const lang = (f.lang || '').toLowerCase();
    if (
      low.endsWith('.sh') ||
      lang === 'sh' ||
      lang === 'bash' ||
      lang === 'shell' ||
      lang === 'console'
    ) {
      for (const line of normalizeNewlines(f.content).split('\n')) {
        const clean = line.replace(/^\$\s+/, '').trim();
        push(clean);
      }
    }
  }

  if (cmds.length === 0) {
    if (mode === 'repl') {
      return ['cds.entities', 'SELECT.from("Books")'];
    }
    return ['btp --format json list accounts/subaccount | jq', 'cf apps', 'mbt validate'];
  }
  return cmds.slice(0, 8);
}

export function navigateCommandHistory(
  history: readonly string[],
  cursor: number,
  direction: 'up' | 'down',
  draft: string,
): { cursor: number; value: string } {
  const len = history.length;
  const clamped = Math.max(0, Math.min(len, cursor));
  if (direction === 'up') {
    if (len === 0) return { cursor: 0, value: draft };
    const next = Math.max(0, clamped - 1);
    return { cursor: next, value: history[next] };
  }
  if (clamped >= len) {
    return { cursor: len, value: draft };
  }
  const next = clamped + 1;
  if (next >= len) {
    return { cursor: len, value: draft };
  }
  return { cursor: next, value: history[next] };
}

function longestCommonPrefix(values: readonly string[]): string {
  if (values.length === 0) return '';
  let prefix = values[0];
  for (let i = 1; i < values.length; i++) {
    const cur = values[i];
    let j = 0;
    while (j < prefix.length && j < cur.length && prefix[j] === cur[j]) j++;
    prefix = prefix.slice(0, j);
    if (!prefix) break;
  }
  return prefix;
}

export function applyTabCompletion(
  input: string,
  completions: readonly string[],
): { nextInput: string; suggestions: string[] } {
  const unique = Array.from(
    new Set(completions.map((c) => String(c || '').trim()).filter(Boolean)),
  );
  if (unique.length === 0) {
    return { nextInput: input, suggestions: [] };
  }

  const lastSpace = input.lastIndexOf(' ');
  const before = lastSpace === -1 ? '' : input.slice(0, lastSpace + 1);
  const token = lastSpace === -1 ? input : input.slice(lastSpace + 1);

  const isFullLine =
    before.length > 0 && unique.every((c) => c.toLowerCase().startsWith(before.toLowerCase()));

  if (unique.length === 1) {
    return {
      nextInput: isFullLine ? unique[0] : `${before}${unique[0]}`,
      suggestions: [],
    };
  }

  const lcp = longestCommonPrefix(unique);
  if (isFullLine) {
    return {
      nextInput: lcp.length > input.length ? lcp : input,
      suggestions: unique,
    };
  }
  return {
    nextInput: lcp.length > token.length ? `${before}${lcp}` : input,
    suggestions: unique,
  };
}

function extractCdsEntityNames(files: readonly PlatformPlaygroundFile[]): string[] {
  const names = new Set<string>();
  for (const f of files) {
    if (!(f.name || '').toLowerCase().endsWith('.cds')) continue;
    const re = /\bentity\s+([A-Za-z_][A-Za-z0-9_]*)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(f.content || '')) !== null) {
      names.add(m[1]);
    }
  }
  return Array.from(names);
}

function hydrateNotebookPlayground(
  root: HTMLElement,
  files: PlatformPlaygroundFile[],
  title: string,
  attrPersona: string,
): void {
  const cells: NotebookCellInput[] = parseNotebookCells(files);
  const supportFiles: PlatformPlaygroundFile[] = getNotebookSupportFiles(files);
  const cellResults = new Map<string, NotebookCellResult>();
  let nextCellSeq = cells.length + 1;
  let running = false;

  root.innerHTML = '';
  root.classList.add('tut-platform-pg--ready', 'tut-platform-pg--notebook');

  // Header
  const header = document.createElement('div');
  header.className = 'tut-platform-pg__header';

  const titleGroup = document.createElement('div');
  titleGroup.className = 'tut-platform-pg__title-group';

  const badge = document.createElement('span');
  badge.className = 'tut-platform-pg__badge tut-platform-pg__badge--notebook';
  badge.textContent = 'Python Notebook';

  const titleSpan = document.createElement('span');
  titleSpan.className = 'tut-platform-pg__title';
  titleSpan.textContent = title;
  titleGroup.append(badge, titleSpan);

  const actions = document.createElement('div');
  actions.className = 'tut-platform-pg__actions';

  const runAllBtn = document.createElement('button');
  runAllBtn.type = 'button';
  runAllBtn.className = 'tut-platform-pg__btn tut-platform-pg__btn--primary';
  runAllBtn.textContent = '▶ Run All';

  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'tut-platform-pg__btn';
  resetBtn.textContent = '↻ Reset Kernel';

  const addCellBtn = document.createElement('button');
  addCellBtn.type = 'button';
  addCellBtn.className = 'tut-platform-pg__btn';
  addCellBtn.textContent = '+ Code Cell';

  const openIdeBtn = document.createElement('button');
  openIdeBtn.type = 'button';
  openIdeBtn.className = 'tut-platform-pg__btn';
  openIdeBtn.textContent = 'Open in Full SAP Business AI Platform Playground ↗';

  actions.append(runAllBtn, resetBtn, addCellBtn, openIdeBtn);
  header.append(titleGroup, actions);

  // Info bar
  const bar = document.createElement('div');
  bar.className = 'tut-platform-pg__bar';

  const shimBadge = document.createElement('span');
  shimBadge.className = 'tut-platform-pg__shim-pill';
  shimBadge.textContent =
    'Shift+Enter to run cell · SAP HANA Cloud (hdbcli) & Generative AI Hub shims active';

  const statusPill = document.createElement('span');
  statusPill.className = 'tut-pg-notebook__status';
  statusPill.textContent = 'Kernel idle';

  bar.append(shimBadge, statusPill);

  const diagBanner = document.createElement('div');
  diagBanner.className = 'tut-pg-notebook__diag';
  diagBanner.hidden = true;

  const stack = document.createElement('div');
  stack.className = 'tut-pg-notebook';

  const cellEditors = new Map<string, HTMLTextAreaElement>();
  const cellContainers = new Map<string, HTMLElement>();
  const cellGutters = new Map<string, HTMLElement>();
  const cellOutputs = new Map<string, HTMLElement>();

  const runCells = async (runUpToIndex?: number, focusNextAfterIdx?: number) => {
    if (running) return;
    running = true;
    runAllBtn.disabled = true;
    diagBanner.hidden = true;
    statusPill.textContent = 'Loading SAP Business AI Platform Python kernel…';

    const targetEnd =
      typeof runUpToIndex === 'number'
        ? Math.max(0, Math.min(cells.length - 1, runUpToIndex))
        : cells.length - 1;

    // Clear stale outputs & execution counts on downstream cells (> targetEnd)
    const clearedIds = pruneDownstreamNotebookResults(cells, cellResults, targetEnd);
    for (const id of clearedIds) {
      const el = cellContainers.get(id);
      const countEl = cellGutters.get(id);
      const outEl = cellOutputs.get(id);
      el?.classList.remove('is-running', 'is-error');
      if (countEl) countEl.textContent = '[ ]';
      if (outEl) {
        outEl.innerHTML = '';
        outEl.hidden = true;
      }
    }

    for (let i = 0; i <= targetEnd; i++) {
      const c = cells[i];
      if (c.kind !== 'code') continue;
      const el = cellContainers.get(c.id);
      const countEl = cellGutters.get(c.id);
      el?.classList.add('is-running');
      el?.classList.remove('is-error');
      if (countEl) countEl.textContent = '[*]';
    }

    try {
      const wasm = await loadPlatformWasm();
      if (typeof wasm.runPythonNotebookJson !== 'function') {
        throw new Error(
          'Notebook execution (runPythonNotebookJson) is not available in the loaded WebAssembly binary.',
        );
      }
      statusPill.textContent = 'Running Python cells…';
      const payload: Record<string, unknown> = {
        files: supportFiles,
        cells: cells.map((c) => ({ id: c.id, kind: c.kind, source: c.source })),
        context: buildPersonaContext(attrPersona),
      };
      if (typeof runUpToIndex === 'number') {
        payload.runUpToIndex = targetEnd;
      }

      const res: PythonNotebookResponse = JSON.parse(
        wasm.runPythonNotebookJson(JSON.stringify(payload)),
      );

      const allowedIds = new Set(cells.slice(0, targetEnd + 1).map((c) => c.id));
      cellResults.clear();
      if (Array.isArray(res.cells)) {
        for (const cr of res.cells) {
          if (allowedIds.has(cr.id)) {
            cellResults.set(cr.id, cr);
          }
        }
      }

      for (const c of cells) {
        const el = cellContainers.get(c.id);
        const countEl = cellGutters.get(c.id);
        const outEl = cellOutputs.get(c.id);
        el?.classList.remove('is-running');
        const cr = cellResults.get(c.id);
        if (c.kind === 'code') {
          if (cr) {
            if (countEl) {
              countEl.textContent =
                typeof cr.executionCount === 'number' ? `[${cr.executionCount}]` : '[ ]';
            }
            if (!cr.ok || cr.error) {
              el?.classList.add('is-error');
            } else {
              el?.classList.remove('is-error');
            }
            if (outEl) {
              const html = renderNotebookCellResultHtml(cr);
              outEl.innerHTML = html;
              outEl.hidden = html.length === 0;
            }
          } else {
            el?.classList.remove('is-error');
            if (countEl) countEl.textContent = '[ ]';
            if (outEl) {
              outEl.innerHTML = '';
              outEl.hidden = true;
            }
          }
        }
      }

      if (Array.isArray(res.diagnostics) && res.diagnostics.length > 0) {
        diagBanner.innerHTML = renderDiagnostics(res.diagnostics);
        diagBanner.hidden = false;
      }

      const fuelText =
        typeof res.totalFuelUsed === 'number' ? ` · ${res.totalFuelUsed} VM steps` : '';
      statusPill.textContent = res.ok ? `Kernel ready${fuelText}` : `Completed with errors${fuelText}`;

      if (typeof focusNextAfterIdx === 'number') {
        for (let j = focusNextAfterIdx + 1; j < cells.length; j++) {
          if (cells[j].kind === 'code') {
            cellEditors.get(cells[j].id)?.focus();
            break;
          }
        }
      }
    } catch (err: any) {
      for (const c of cells) {
        cellContainers.get(c.id)?.classList.remove('is-running');
        if (c.kind === 'code') {
          const countEl = cellGutters.get(c.id);
          const prev = cellResults.get(c.id);
          if (countEl) {
            countEl.textContent =
              prev && typeof prev.executionCount === 'number' ? `[${prev.executionCount}]` : '[ ]';
          }
        }
      }
      diagBanner.innerHTML = `<div class="tut-platform-pg__diag is-error">Failed to execute Python notebook: ${escapeHtml(err?.message || String(err))}</div>`;
      diagBanner.hidden = false;
      statusPill.textContent = 'Kernel error';
    } finally {
      running = false;
      runAllBtn.disabled = false;
    }
  };

  const renderCells = () => {
    stack.innerHTML = '';
    cellEditors.clear();
    cellContainers.clear();
    cellGutters.clear();
    cellOutputs.clear();

    cells.forEach((cell, idx) => {
      const cellEl = document.createElement('div');
      cellEl.className = `tut-pg-cell tut-pg-cell--${cell.kind}`;
      cellEl.dataset.cellId = cell.id;
      cellContainers.set(cell.id, cellEl);

      const gutter = document.createElement('div');
      gutter.className = 'tut-pg-cell__gutter';

      const body = document.createElement('div');
      body.className = 'tut-pg-cell__body';

      if (cell.kind === 'markdown') {
        const mdBadge = document.createElement('span');
        mdBadge.className = 'tut-pg-cell__count tut-pg-cell__count--md';
        mdBadge.textContent = 'MD';
        gutter.appendChild(mdBadge);

        const mdView = document.createElement('div');
        mdView.className = 'tut-pg-cell__md';
        mdView.innerHTML = renderSimpleMarkdownHtml(cell.source);
        mdView.title = 'Double-click to edit markdown cell';

        const mdEditor = document.createElement('textarea');
        mdEditor.className = 'tut-pg-cell__md-editor';
        mdEditor.value = cell.source;
        mdEditor.rows = Math.max(2, cell.source.split('\n').length);
        mdEditor.hidden = true;
        mdEditor.setAttribute('aria-label', `Markdown cell ${idx + 1}`);

        const finishEdit = () => {
          cell.source = mdEditor.value;
          mdView.innerHTML = renderSimpleMarkdownHtml(cell.source);
          mdEditor.hidden = true;
          mdView.hidden = false;
        };

        mdView.addEventListener('dblclick', () => {
          mdView.hidden = true;
          mdEditor.hidden = false;
          mdEditor.rows = Math.max(2, cell.source.split('\n').length);
          mdEditor.focus();
        });
        mdEditor.addEventListener('blur', finishEdit);
        mdEditor.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter' && (ev.shiftKey || ev.ctrlKey || ev.metaKey)) {
            ev.preventDefault();
            finishEdit();
          }
        });

        body.append(mdView, mdEditor);
      } else {
        const existingRes = cellResults.get(cell.id);
        const countBadge = document.createElement('span');
        countBadge.className = 'tut-pg-cell__count';
        countBadge.textContent =
          existingRes && typeof existingRes.executionCount === 'number'
            ? `[${existingRes.executionCount}]`
            : '[ ]';
        cellGutters.set(cell.id, countBadge);

        const gutterRunBtn = document.createElement('button');
        gutterRunBtn.type = 'button';
        gutterRunBtn.className = 'tut-pg-cell__run-btn';
        gutterRunBtn.title = 'Run cell (Shift+Enter)';
        gutterRunBtn.setAttribute('aria-label', `Run code cell ${idx + 1}`);
        gutterRunBtn.textContent = '▶';
        gutterRunBtn.addEventListener('click', () => void runCells(idx));

        gutter.append(countBadge, gutterRunBtn);

        const toolbar = document.createElement('div');
        toolbar.className = 'tut-pg-cell__toolbar';

        const runCellBtn = document.createElement('button');
        runCellBtn.type = 'button';
        runCellBtn.className = 'tut-pg-cell__mini-btn';
        runCellBtn.textContent = '▶ Run (Shift+Enter)';
        runCellBtn.addEventListener('click', () => void runCells(idx));
        toolbar.appendChild(runCellBtn);

        if (cells.filter((c) => c.kind === 'code').length > 1) {
          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'tut-pg-cell__mini-btn tut-pg-cell__mini-btn--danger';
          delBtn.textContent = '× Remove';
          delBtn.addEventListener('click', () => {
            cells.splice(idx, 1);
            cellResults.delete(cell.id);
            renderCells();
          });
          toolbar.appendChild(delBtn);
        }

        const editorWrap = document.createElement('div');
        editorWrap.className = 'tut-platform-pg__editor-wrap tut-pg-cell__editor-wrap';

        const highlightPre = document.createElement('pre');
        highlightPre.className = 'tut-platform-pg__highlight';
        highlightPre.setAttribute('aria-hidden', 'true');
        const highlightCode = document.createElement('code');
        highlightPre.appendChild(highlightCode);

        const editor = document.createElement('textarea');
        editor.className = 'tut-platform-pg__editor tut-pg-cell__editor';
        editor.spellcheck = false;
        editor.setAttribute('autocomplete', 'off');
        editor.setAttribute('autocorrect', 'off');
        editor.setAttribute('autocapitalize', 'off');
        editor.setAttribute('aria-label', `Python code cell ${idx + 1}`);
        editor.value = cell.source;
        const sizeEditor = () => {
          editor.rows = Math.min(18, Math.max(2, editor.value.split('\n').length));
        };
        sizeEditor();

        const syncScroll = () => {
          highlightPre.scrollTop = editor.scrollTop;
          highlightPre.scrollLeft = editor.scrollLeft;
        };
        const updateCellHighlight = () => {
          cell.source = editor.value;
          sizeEditor();
          const trailing = editor.value.endsWith('\n') ? ' ' : '\n';
          highlightCode.innerHTML =
            highlightPlatformSourceToHtml(`${cell.id}.py`, editor.value, 'python') + trailing;
          syncScroll();
        };

        editor.addEventListener('input', updateCellHighlight);
        editor.addEventListener('scroll', syncScroll);
        editor.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter' && ev.shiftKey) {
            ev.preventDefault();
            void runCells(idx, idx);
          } else if ((ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) || ev.key === 'F9') {
            ev.preventDefault();
            void runCells(idx);
          } else if (ev.key === 'Tab') {
            ev.preventDefault();
            const start = editor.selectionStart;
            const end = editor.selectionEnd;
            editor.value = editor.value.slice(0, start) + '  ' + editor.value.slice(end);
            editor.selectionStart = editor.selectionEnd = start + 2;
            updateCellHighlight();
          }
        });

        updateCellHighlight();
        cellEditors.set(cell.id, editor);
        editorWrap.append(highlightPre, editor);

        const outEl = document.createElement('div');
        outEl.className = 'tut-pg-cell__output';
        if (existingRes) {
          const html = renderNotebookCellResultHtml(existingRes);
          outEl.innerHTML = html;
          outEl.hidden = html.length === 0;
          if (!existingRes.ok || existingRes.error) cellEl.classList.add('is-error');
        } else {
          outEl.hidden = true;
        }
        cellOutputs.set(cell.id, outEl);

        body.append(toolbar, editorWrap, outEl);
      }

      cellEl.append(gutter, body);
      stack.appendChild(cellEl);
    });
  };

  renderCells();

  runAllBtn.addEventListener('click', () => void runCells());
  resetBtn.addEventListener('click', () => {
    cellResults.clear();
    diagBanner.hidden = true;
    statusPill.textContent = 'Kernel reset';
    renderCells();
  });
  addCellBtn.addEventListener('click', () => {
    const newId = `cell-${nextCellSeq++}`;
    cells.push({ id: newId, kind: 'code', source: '' });
    renderCells();
    cellEditors.get(newId)?.focus();
  });

  openIdeBtn.addEventListener('click', async () => {
    const ipynbName = files.find(isIpynbFile)?.name || 'notebook.ipynb';
    const exportFiles: PlatformPlaygroundFile[] = [
      { name: ipynbName, content: serializeNotebookToIpynb(cells) },
      ...supportFiles,
    ];
    const hash = await encodePlatformIdeHash({
      runtime: 'python',
      mode: 'notebook',
      title,
      active: ipynbName,
      persona: attrPersona || undefined,
      files: exportFiles,
    });
    window.open(`/platform-playground/#${hash}`, '_blank', 'noopener');
  });

  root.append(header, bar, diagBanner, stack);
}

function hydrateTerminalPlayground(
  root: HTMLElement,
  files: PlatformPlaygroundFile[],
  runtime: PlatformRuntime,
  mode: 'terminal' | 'repl',
  title: string,
  attrCommand: string,
  attrPersona: string,
): void {
  const DEFAULT_CLI_PROMPT = 'developer@sap-platform:~/workspace $';
  const DEFAULT_REPL_PROMPT = 'cds >';

  const workspaceFiles: PlatformPlaygroundFile[] = files.map((f) => ({ ...f }));
  const starterCommands = extractTerminalStarterCommands(workspaceFiles, attrCommand, mode);
  let activeReplMode = mode === 'repl';
  let currentPrompt = activeReplMode ? DEFAULT_REPL_PROMPT : DEFAULT_CLI_PROMPT;
  let sessionHistory: string[] = [];
  let replHistory: string[] = [];
  let commandHistory: string[] = [];
  let historyCursor = 0;
  let historyDraft = '';
  let running = false;

  root.innerHTML = '';
  root.classList.add('tut-platform-pg--ready', `tut-platform-pg--${mode}`);

  // Header
  const header = document.createElement('div');
  header.className = 'tut-platform-pg__header';

  const titleGroup = document.createElement('div');
  titleGroup.className = 'tut-platform-pg__title-group';

  const badge = document.createElement('span');
  badge.className =
    mode === 'repl'
      ? 'tut-platform-pg__badge tut-platform-pg__badge--repl'
      : 'tut-platform-pg__badge tut-platform-pg__badge--terminal';
  badge.textContent = mode === 'repl' ? 'CAP REPL' : 'CLI Terminal';

  const titleSpan = document.createElement('span');
  titleSpan.className = 'tut-platform-pg__title';
  titleSpan.textContent = title;
  titleGroup.append(badge, titleSpan);

  const actions = document.createElement('div');
  actions.className = 'tut-platform-pg__actions';

  const personaSelect = createPersonaSelect(attrPersona);

  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'tut-platform-pg__btn';
  clearBtn.textContent = 'Clear';

  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'tut-platform-pg__btn';
  resetBtn.textContent = '↻ Reset Session';

  const openIdeBtn = document.createElement('button');
  openIdeBtn.type = 'button';
  openIdeBtn.className = 'tut-platform-pg__btn';
  openIdeBtn.textContent = 'Open in Full SAP Business AI Platform Playground ↗';

  actions.append(personaSelect, clearBtn, resetBtn, openIdeBtn);
  header.append(titleGroup, actions);

  // Starter commands chip bar
  const starterBar = document.createElement('div');
  starterBar.className = 'tut-pg-terminal__starters';
  const starterLabel = document.createElement('span');
  starterLabel.className = 'tut-platform-pg__bar-label';
  starterLabel.textContent = 'Try:';
  starterBar.appendChild(starterLabel);

  // Terminal container
  const termBox = document.createElement('div');
  termBox.className = 'tut-pg-terminal';

  const screen = document.createElement('div');
  screen.className = 'tut-pg-terminal__screen';
  screen.setAttribute('role', 'log');
  screen.setAttribute('aria-live', 'polite');

  const appendWelcome = () => {
    const bannerText = activeReplMode
      ? 'SAP CAP Interactive REPL (WebAssembly) — evaluate CDS queries, cds.entities, or type .help'
      : 'SAP Business AI Platform CLI Simulator (WebAssembly) — supports btp, cf, mbt, curl, kubectl, hana-cli, aem, jq, and cds repl. Press Tab to autocomplete, ↑/↓ for history.';
    screen.insertAdjacentHTML(
      'beforeend',
      renderTerminalLineHtml({ text: bannerText, ansiKind: 'muted' }),
    );
  };
  appendWelcome();

  const completionsBar = document.createElement('div');
  completionsBar.className = 'tut-pg-terminal__completions';
  completionsBar.hidden = true;

  const inputRow = document.createElement('div');
  inputRow.className = 'tut-pg-terminal__input-row';

  const promptEl = document.createElement('span');
  promptEl.className = 'tut-pg-terminal__prompt';
  promptEl.textContent = currentPrompt;

  const inputEl = document.createElement('input');
  inputEl.type = 'text';
  inputEl.className = 'tut-pg-terminal__input';
  inputEl.spellcheck = false;
  inputEl.setAttribute('autocomplete', 'off');
  inputEl.setAttribute('autocorrect', 'off');
  inputEl.setAttribute('autocapitalize', 'off');
  inputEl.setAttribute(
    'aria-label',
    mode === 'repl' ? 'CAP REPL expression input' : 'Platform CLI command input',
  );
  inputEl.placeholder =
    starterCommands[0] || (activeReplMode ? 'SELECT.from("Books")' : 'btp --format json list accounts/subaccount | jq');

  inputRow.append(promptEl, inputEl);
  termBox.append(screen, completionsBar, inputRow);

  // Clicking anywhere on the dark screen focuses the live prompt input
  screen.addEventListener('click', () => {
    const sel = typeof window !== 'undefined' ? window.getSelection()?.toString() : '';
    if (!sel) inputEl.focus();
  });

  const scrollBottom = () => {
    screen.scrollTop = screen.scrollHeight;
  };

  const appendLines = (lines: CliOutputLine[]) => {
    if (!lines.length) return;
    screen.insertAdjacentHTML('beforeend', lines.map(renderTerminalLineHtml).join(''));
    scrollBottom();
  };

  const executeCommand = async (rawCommand: string) => {
    const cmd = rawCommand.trim();
    completionsBar.hidden = true;
    completionsBar.innerHTML = '';

    if (!cmd) return;
    if (running) return;

    appendLines([{ text: `${currentPrompt} ${cmd}`, ansiKind: 'prompt' }]);

    commandHistory.push(cmd);
    historyCursor = commandHistory.length;
    historyDraft = '';
    inputEl.value = '';

    if (cmd === 'clear' || cmd === '.clear') {
      screen.innerHTML = '';
      return;
    }

    // Support entering/leaving `cds repl` seamlessly inside `mode="terminal"`
    if (mode === 'terminal' && !activeReplMode && /^cds\s+repl\b/i.test(cmd)) {
      activeReplMode = true;
      currentPrompt = DEFAULT_REPL_PROMPT;
      promptEl.textContent = currentPrompt;
      appendLines([
        {
          text: 'Entered SAP CAP interactive REPL. Type `.exit` to return to the platform shell.',
          ansiKind: 'info',
        },
      ]);
      return;
    }
    if (mode === 'terminal' && activeReplMode && (cmd === '.exit' || cmd === 'exit')) {
      activeReplMode = false;
      currentPrompt = DEFAULT_CLI_PROMPT;
      promptEl.textContent = currentPrompt;
      appendLines([{ text: 'Returned to SAP Business AI Platform CLI shell.', ansiKind: 'muted' }]);
      return;
    }

    running = true;
    inputEl.disabled = true;
    const loadingEl = document.createElement('div');
    loadingEl.className = 'tut-pg-terminal__line tut-pg-terminal__line--muted';
    loadingEl.textContent = loadedWasm
      ? 'Executing…'
      : 'Loading SAP Business AI Platform WebAssembly runtime…';
    screen.appendChild(loadingEl);
    scrollBottom();

    try {
      const wasm = await loadPlatformWasm();
      const context = buildPersonaContext(personaSelect.value || attrPersona);
      const wsFiles = workspaceFiles.map((f) => ({ name: f.name, content: f.content }));

      if (activeReplMode) {
        if (typeof wasm.runCapReplJson !== 'function') {
          throw new Error(
            'CAP REPL execution (runCapReplJson) is not available in the loaded WebAssembly binary.',
          );
        }
        const res: CapReplResponse = JSON.parse(
          wasm.runCapReplJson(
            JSON.stringify({
              files: wsFiles,
              history: replHistory,
              line: cmd,
              context,
            }),
          ),
        );
        loadingEl.remove();

        const outLines: CliOutputLine[] = [];
        if (Array.isArray(res.diagnostics)) {
          for (const d of res.diagnostics) {
            outLines.push({
              text: `${d.code ? `[${d.code}] ` : ''}${d.message || String(d)}`,
              ansiKind: String(d.severity || '').toLowerCase() === 'warning' ? 'warn' : 'error',
            });
          }
        }
        if (Array.isArray(res.console)) {
          for (const entry of res.console) {
            if (entry?.text) {
              outLines.push({
                text: String(entry.text),
                ansiKind: String(entry.level || 'default').toLowerCase(),
              });
            }
          }
        }
        if (typeof res.output === 'string' && res.output.length > 0) {
          for (const l of normalizeNewlines(res.output).split('\n')) {
            outLines.push({ text: l, ansiKind: res.ok ? 'default' : 'error' });
          }
        } else if (res.value !== undefined) {
          const formatted =
            typeof res.value === 'string' ? res.value : JSON.stringify(res.value, null, 2);
          for (const l of formatted.split('\n')) {
            outLines.push({ text: l, ansiKind: 'json' });
          }
        }
        appendLines(outLines);
        if (res.ok) replHistory.push(cmd);
      } else {
        if (typeof wasm.runPlatformCliSessionJson !== 'function') {
          throw new Error(
            'Interactive CLI session (runPlatformCliSessionJson) is not available in the loaded WebAssembly binary.',
          );
        }
        const res: PlatformCliSessionResponse = JSON.parse(
          wasm.runPlatformCliSessionJson(
            JSON.stringify({
              files: wsFiles,
              history: sessionHistory,
              command: cmd,
              context,
            }),
          ),
        );
        loadingEl.remove();

        if (typeof res.prompt === 'string' && res.prompt.trim()) {
          currentPrompt = res.prompt.trim();
          promptEl.textContent = currentPrompt;
        }
        if (Array.isArray(res.lines) && res.lines.length > 0) {
          const outputLines = stripDuplicateTerminalEcho(res.lines, cmd);
          if (outputLines.length > 0) {
            appendLines(outputLines);
          }
        }
        if (res.ok) {
          sessionHistory.push(cmd);
        }
      }
    } catch (err: any) {
      loadingEl.remove();
      appendLines([
        {
          text: `Error: ${err?.message || String(err)}`,
          ansiKind: 'error',
        },
      ]);
    } finally {
      running = false;
      inputEl.disabled = false;
      inputEl.focus();
    }
  };

  const handleTabComplete = async () => {
    const current = inputEl.value;
    completionsBar.hidden = true;
    completionsBar.innerHTML = '';

    try {
      let candidates: string[] = [];
      if (activeReplMode) {
        const entityHints = extractCdsEntityNames(workspaceFiles).map((e) => `SELECT.from("${e}")`);
        const replBuiltins = [
          'cds.entities',
          'cds.ql',
          'SELECT.from(',
          'INSERT.into(',
          'UPDATE(',
          'DELETE.from(',
          '.help',
          '.clear',
          '.exit',
          ...entityHints,
        ];
        const low = current.toLowerCase();
        candidates = replBuiltins.filter((c) => c.toLowerCase().startsWith(low));
      } else {
        const wasm = await loadPlatformWasm();
        if (typeof wasm.runPlatformCliSessionJson === 'function') {
          const context = buildPersonaContext(personaSelect.value || attrPersona);
          const res: PlatformCliSessionResponse = JSON.parse(
            wasm.runPlatformCliSessionJson(
              JSON.stringify({
                files: workspaceFiles.map((f) => ({ name: f.name, content: f.content })),
                history: sessionHistory,
                command: '',
                completePrefix: current,
                context,
              }),
            ),
          );
          if (Array.isArray(res.completions)) {
            candidates = res.completions;
          }
        }
      }

      const { nextInput, suggestions } = applyTabCompletion(current, candidates);
      inputEl.value = nextInput;
      if (suggestions.length > 0) {
        completionsBar.innerHTML = suggestions
          .map(
            (s) =>
              `<button type="button" class="tut-pg-terminal__completion-item">${escapeHtml(s)}</button>`,
          )
          .join('');
        completionsBar.hidden = false;
        completionsBar
          .querySelectorAll<HTMLButtonElement>('.tut-pg-terminal__completion-item')
          .forEach((btn, i) => {
            btn.addEventListener('click', () => {
              const applied = applyTabCompletion(inputEl.value, [suggestions[i]]);
              inputEl.value = applied.nextInput;
              completionsBar.hidden = true;
              inputEl.focus();
            });
          });
      }
    } catch {
      // Ignore autocomplete errors silently
    }
  };

  for (const cmd of starterCommands) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'tut-pg-terminal__chip';
    chip.textContent = cmd;
    chip.title = `Run: ${cmd}`;
    chip.addEventListener('click', () => void executeCommand(cmd));
    starterBar.appendChild(chip);
  }

  inputEl.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      void executeCommand(inputEl.value);
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      if (historyCursor === commandHistory.length) {
        historyDraft = inputEl.value;
      }
      const next = navigateCommandHistory(commandHistory, historyCursor, 'up', historyDraft);
      historyCursor = next.cursor;
      inputEl.value = next.value;
    } else if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      const next = navigateCommandHistory(commandHistory, historyCursor, 'down', historyDraft);
      historyCursor = next.cursor;
      inputEl.value = next.value;
    } else if (ev.key === 'Tab') {
      ev.preventDefault();
      void handleTabComplete();
    } else if (ev.key === 'l' && ev.ctrlKey) {
      ev.preventDefault();
      screen.innerHTML = '';
    }
  });

  clearBtn.addEventListener('click', () => {
    screen.innerHTML = '';
    completionsBar.hidden = true;
    inputEl.focus();
  });

  resetBtn.addEventListener('click', () => {
    sessionHistory = [];
    replHistory = [];
    activeReplMode = mode === 'repl';
    currentPrompt = activeReplMode ? DEFAULT_REPL_PROMPT : DEFAULT_CLI_PROMPT;
    promptEl.textContent = currentPrompt;
    screen.innerHTML = '';
    completionsBar.hidden = true;
    appendWelcome();
    inputEl.focus();
  });

  openIdeBtn.addEventListener('click', async () => {
    const activeName = workspaceFiles[0]?.name || 'commands.sh';
    const hash = await encodePlatformIdeHash({
      runtime,
      mode,
      title,
      active: activeName,
      command: commandHistory[commandHistory.length - 1] || attrCommand || starterCommands[0],
      persona: personaSelect.value || attrPersona || undefined,
      files: workspaceFiles,
    });
    window.open(`/platform-playground/#${hash}`, '_blank', 'noopener');
  });

  // Optional collapsible workspace files drawer when non-shell config/schema files exist
  const editableFiles = workspaceFiles.filter((f) => {
    const low = (f.name || '').toLowerCase();
    return !low.endsWith('.sh');
  });
  let filesDrawer: HTMLDetailsElement | null = null;
  if (editableFiles.length > 0) {
    filesDrawer = document.createElement('details');
    filesDrawer.className = 'tut-pg-terminal__files';
    const summary = document.createElement('summary');
    summary.textContent = `Workspace Files (${editableFiles.map((f) => f.name).join(', ')})`;
    filesDrawer.appendChild(summary);

    let drawerIdx = 0;
    const dTabs = document.createElement('div');
    dTabs.className = 'tut-platform-pg__tabs';
    const dEditor = document.createElement('textarea');
    dEditor.className = 'tut-pg-terminal__file-editor';
    dEditor.spellcheck = false;
    dEditor.rows = Math.min(12, Math.max(4, editableFiles[0].content.split('\n').length));
    dEditor.value = editableFiles[0].content;
    dEditor.addEventListener('input', () => {
      editableFiles[drawerIdx].content = dEditor.value;
    });

    const renderDrawerTabs = () => {
      dTabs.innerHTML = '';
      editableFiles.forEach((f, idx) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'tut-platform-pg__tab' + (idx === drawerIdx ? ' is-active' : '');
        b.textContent = f.name;
        b.addEventListener('click', () => {
          editableFiles[drawerIdx].content = dEditor.value;
          drawerIdx = idx;
          dEditor.value = editableFiles[drawerIdx].content;
          dEditor.rows = Math.min(12, Math.max(4, dEditor.value.split('\n').length));
          renderDrawerTabs();
        });
        dTabs.appendChild(b);
      });
    };
    renderDrawerTabs();
    filesDrawer.append(dTabs, dEditor);
  }

  root.append(header, starterBar, termBox);
  if (filesDrawer) root.append(filesDrawer);
}

function hydratePlatformPlayground(root: HTMLElement): void {
  const jsonEl = root.querySelector<HTMLScriptElement>('script.tut-platform-playground-files');
  if (!jsonEl) return;

  let files: PlatformPlaygroundFile[] = [];
  try {
    files = JSON.parse(jsonEl.textContent || '[]');
  } catch {
    return;
  }
  if (!Array.isArray(files)) return;

  const rawMode = (root.dataset.mode || 'standard').toLowerCase();
  const mode: PlatformPlaygroundMode =
    rawMode === 'notebook' || rawMode === 'terminal' || rawMode === 'repl'
      ? rawMode
      : 'standard';

  if (files.length === 0 && mode === 'standard') return;

  const rawRuntime = (root.dataset.runtime || 'cap').toLowerCase();
  const runtime: PlatformRuntime =
    rawRuntime === 'cap' ||
    rawRuntime === 'python' ||
    rawRuntime === 'platform' ||
    rawRuntime === 'mesh'
      ? rawRuntime
      : 'cap';

  const title = root.dataset.title || 'SAP Business AI Platform Playground';
  const attrRequest = root.dataset.request || '';
  const attrCommand = root.dataset.command || '';
  const attrPersona = root.dataset.persona || 'admin';

  if (mode === 'notebook') {
    hydrateNotebookPlayground(root, files, title, attrPersona);
    return;
  }
  if (mode === 'terminal' || mode === 'repl') {
    hydrateTerminalPlayground(root, files, runtime, mode, title, attrCommand, attrPersona);
    return;
  }

  let activeIdx = 0;

  root.innerHTML = '';
  root.classList.add('tut-platform-pg--ready');

  // Header
  const header = document.createElement('div');
  header.className = 'tut-platform-pg__header';

  const titleGroup = document.createElement('div');
  titleGroup.className = 'tut-platform-pg__title-group';

  const badgeInfo = RUNTIME_BADGES[runtime];
  const badge = document.createElement('span');
  badge.className = `tut-platform-pg__badge ${badgeInfo.cls}`;
  badge.textContent = badgeInfo.label;

  const titleSpan = document.createElement('span');
  titleSpan.className = 'tut-platform-pg__title';
  titleSpan.textContent = title;

  titleGroup.append(badge, titleSpan);

  const actions = document.createElement('div');
  actions.className = 'tut-platform-pg__actions';

  const runBtn = document.createElement('button');
  runBtn.type = 'button';
  runBtn.className = 'tut-platform-pg__btn tut-platform-pg__btn--primary';
  runBtn.textContent =
    runtime === 'cap'
      ? 'Run OData Request (F9)'
      : runtime === 'python'
        ? 'Run Python (F9)'
        : runtime === 'platform'
          ? 'Run CLI (F9)'
          : 'Run Mesh Request (F9)';

  const extraButtons: HTMLButtonElement[] = [];

  const compileCdsBtn = document.createElement('button');
  compileCdsBtn.type = 'button';
  compileCdsBtn.className = 'tut-platform-pg__btn';
  compileCdsBtn.textContent = 'Compile CDS (SQL/EDMX)';
  if (runtime === 'cap') extraButtons.push(compileCdsBtn);

  const testRouteBtn = document.createElement('button');
  testRouteBtn.type = 'button';
  testRouteBtn.className = 'tut-platform-pg__btn';
  testRouteBtn.textContent = 'Test AppRouter Route';

  const lintMtaBtn = document.createElement('button');
  lintMtaBtn.type = 'button';
  lintMtaBtn.className = 'tut-platform-pg__btn';
  lintMtaBtn.textContent = 'Lint mta.yaml';

  if (runtime === 'platform') {
    extraButtons.push(testRouteBtn, lintMtaBtn);
  }

  const openIdeBtn = document.createElement('button');
  openIdeBtn.type = 'button';
  openIdeBtn.className = 'tut-platform-pg__btn';
  openIdeBtn.textContent = 'Open in Full SAP Business AI Platform Playground ↗';

  actions.append(runBtn, ...extraButtons, openIdeBtn);
  header.append(titleGroup, actions);

  // Runtime-specific interactive bar
  const bar = document.createElement('div');
  bar.className = 'tut-platform-pg__bar';

  let methodSelect: HTMLSelectElement | null = null;
  let pathInput: HTMLInputElement | null = null;
  let bodyInput: HTMLTextAreaElement | null = null;
  let personaSelect: HTMLSelectElement | null = null;
  let commandInput: HTMLInputElement | null = null;

  if (runtime === 'cap' || runtime === 'mesh') {
    const fallbackPath =
      runtime === 'cap' ? inferDefaultCapPath(files) : inferDefaultRoutePath(files);
    const parsed = parseHttpRequestString(attrRequest, fallbackPath);

    methodSelect = createMethodSelect(parsed.method);
    pathInput = document.createElement('input');
    pathInput.type = 'text';
    pathInput.className = 'tut-platform-pg__input';
    pathInput.value = parsed.path;
    pathInput.placeholder = fallbackPath;
    pathInput.setAttribute('aria-label', 'Request path');

    personaSelect = createPersonaSelect(attrPersona);

    bodyInput = document.createElement('textarea');
    bodyInput.className = 'tut-platform-pg__body-input';
    bodyInput.rows = 3;
    bodyInput.placeholder = '{"title": "SAP CAP Guide", "stock": 10}';
    bodyInput.setAttribute('aria-label', 'JSON request body');
    const syncBodyVisibility = () => {
      if (!methodSelect || !bodyInput) return;
      const m = methodSelect.value.toUpperCase();
      bodyInput.hidden = !(m === 'POST' || m === 'PATCH' || m === 'PUT');
    };
    methodSelect.addEventListener('change', syncBodyVisibility);
    syncBodyVisibility();

    bar.append(methodSelect, pathInput, personaSelect, bodyInput);
  } else if (runtime === 'python') {
    const shimBadge = document.createElement('span');
    shimBadge.className = 'tut-platform-pg__shim-pill';
    shimBadge.textContent = 'Mock shims active: SAP HANA Cloud (hdbcli) · Generative AI Hub SDK';
    bar.append(shimBadge);
  } else if (runtime === 'platform') {
    const cmdLabel = document.createElement('span');
    cmdLabel.className = 'tut-platform-pg__bar-label';
    cmdLabel.textContent = 'CLI:';

    commandInput = document.createElement('input');
    commandInput.type = 'text';
    commandInput.className = 'tut-platform-pg__input';
    commandInput.value = inferDefaultCommands(files, attrCommand);
    commandInput.placeholder = 'cf apps';
    commandInput.setAttribute('aria-label', 'Platform CLI command');

    const routeParsed = parseHttpRequestString(attrRequest, inferDefaultRoutePath(files));
    pathInput = document.createElement('input');
    pathInput.type = 'text';
    pathInput.className = 'tut-platform-pg__input tut-platform-pg__input--route';
    pathInput.value = `${routeParsed.method} ${routeParsed.path}`;
    pathInput.placeholder = 'GET /api/catalog/Books';
    pathInput.setAttribute('aria-label', 'AppRouter test route');

    personaSelect = createPersonaSelect(attrPersona);
    bar.append(cmdLabel, commandInput, pathInput, personaSelect);
  }

  // Tabs
  const tabs = document.createElement('div');
  tabs.className = 'tut-platform-pg__tabs';

  // Editor + synchronized highlight backdrop
  const editorWrap = document.createElement('div');
  editorWrap.className = 'tut-platform-pg__editor-wrap';

  const highlightPre = document.createElement('pre');
  highlightPre.className = 'tut-platform-pg__highlight';
  highlightPre.setAttribute('aria-hidden', 'true');
  const highlightCode = document.createElement('code');
  highlightPre.appendChild(highlightCode);

  const editor = document.createElement('textarea');
  editor.className = 'tut-platform-pg__editor';
  editor.spellcheck = false;
  editor.setAttribute('autocomplete', 'off');
  editor.setAttribute('autocorrect', 'off');
  editor.setAttribute('autocapitalize', 'off');
  editor.setAttribute('aria-label', `${title} code editor`);
  editor.rows = Math.min(18, Math.max(6, files[0].content.split('\n').length));
  editor.value = files[0].content;

  editorWrap.append(highlightPre, editor);

  const outPane = document.createElement('div');
  outPane.className = 'tut-platform-pg__output';
  outPane.hidden = true;

  const syncScroll = () => {
    highlightPre.scrollTop = editor.scrollTop;
    highlightPre.scrollLeft = editor.scrollLeft;
  };

  let highlightSeq = 0;
  const updateHighlight = () => {
    const seq = ++highlightSeq;
    const activeFile = files[activeIdx];
    const fileName = activeFile?.name || 'main.cds';
    const lang = detectPlatformSourceLang(fileName, activeFile?.lang);
    const text = editor.value;
    const trailing = text.endsWith('\n') ? ' ' : '\n';

    if (loadedWasm && typeof loadedWasm.highlightSourceJson === 'function') {
      try {
        const res = JSON.parse(
          loadedWasm.highlightSourceJson(JSON.stringify({ lang, source: text })),
        );
        if (seq === highlightSeq && Array.isArray(res.spans) && res.spans.length > 0) {
          highlightCode.innerHTML = renderWasmSpansToHtml(text, res.spans) + trailing;
          syncScroll();
          return;
        }
      } catch {
        // Fall through to lightweight JS highlighter
      }
    }

    highlightCode.innerHTML = highlightPlatformSourceToHtml(fileName, text, activeFile?.lang) + trailing;
    syncScroll();
  };

  editor.addEventListener('input', updateHighlight);
  editor.addEventListener('scroll', syncScroll);

  const renderTabs = () => {
    tabs.innerHTML = '';
    files.forEach((f, idx) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tut-platform-pg__tab' + (idx === activeIdx ? ' is-active' : '');
      b.textContent = f.name;
      b.addEventListener('click', () => {
        files[activeIdx].content = editor.value;
        activeIdx = idx;
        editor.value = files[activeIdx].content;
        editor.rows = Math.min(18, Math.max(6, editor.value.split('\n').length));
        renderTabs();
        updateHighlight();
      });
      tabs.appendChild(b);
    });
  };
  renderTabs();
  updateHighlight();

  const snapshotFiles = () => {
    files[activeIdx].content = editor.value;
    return files.map((f) => ({ name: f.name, content: f.content }));
  };

  const buildRequestPayload = () => {
    const method = (methodSelect?.value || 'GET').toUpperCase();
    const path = (pathInput?.value || '').trim() || '/odata/v4/catalog/Books';
    const req: { method: string; path: string; body?: unknown } = { method, path };
    if (bodyInput && !bodyInput.hidden && bodyInput.value.trim()) {
      try {
        req.body = JSON.parse(bodyInput.value);
      } catch {
        req.body = bodyInput.value;
      }
    }
    return req;
  };

  const doRun = async () => {
    const wsFiles = snapshotFiles();
    outPane.hidden = false;
    outPane.innerHTML =
      '<div class="tut-platform-pg__muted">Loading SAP Business AI Platform WebAssembly runtime…</div>';
    try {
      const wasm = await loadPlatformWasm();
      const persona = personaSelect?.value || attrPersona || 'admin';
      const context = buildPersonaContext(persona);

      if (runtime === 'cap') {
        const res = JSON.parse(
          wasm.runCapWorkspaceJson(
            JSON.stringify({
              files: wsFiles,
              request: buildRequestPayload(),
              context,
            }),
          ),
        );
        outPane.innerHTML = renderCapRunOutput(res);
      } else if (runtime === 'python') {
        const activeFile = files[activeIdx];
        const entryFile = activeFile?.name.endsWith('.py')
          ? activeFile.name
          : files.find((f) => f.name.endsWith('.py'))?.name;
        const res = JSON.parse(
          wasm.runPythonWorkspaceJson(
            JSON.stringify({
              files: wsFiles,
              entryFile,
              context,
            }),
          ),
        );
        outPane.innerHTML = renderPythonOutput(res);
      } else if (runtime === 'platform') {
        const rawCmd = (commandInput?.value || '').trim();
        const commands = rawCmd
          ? rawCmd
              .split(/\n|&&|;/)
              .map((c) => c.trim())
              .filter(Boolean)
          : ['cf apps'];
        const res = JSON.parse(
          wasm.runPlatformSimJson(
            JSON.stringify({
              files: wsFiles,
              commands,
              context,
            }),
          ),
        );
        outPane.innerHTML = renderPlatformSimOutput(res);
      } else {
        const res = JSON.parse(
          wasm.runMeshRequestJson(
            JSON.stringify({
              files: wsFiles,
              request: buildRequestPayload(),
              persona,
              context,
            }),
          ),
        );
        outPane.innerHTML = renderMeshOutput(res);
      }
      updateHighlight();
    } catch (err: any) {
      outPane.innerHTML = `<div class="tut-platform-pg__diag is-error">Failed to execute WebAssembly runtime: ${escapeHtml(err?.message || String(err))}</div>`;
    }
  };

  const doCompileCds = async () => {
    const wsFiles = snapshotFiles();
    outPane.hidden = false;
    outPane.innerHTML =
      '<div class="tut-platform-pg__muted">Compiling CAP CDS to SQL DDL & OData V4 EDMX…</div>';
    try {
      const wasm = await loadPlatformWasm();
      const res = JSON.parse(wasm.compileCapCdsJson(JSON.stringify({ files: wsFiles })));
      outPane.innerHTML = renderCapCompileOutput(res);
      updateHighlight();
    } catch (err: any) {
      outPane.innerHTML = `<div class="tut-platform-pg__diag is-error">CDS compilation failed: ${escapeHtml(err?.message || String(err))}</div>`;
    }
  };

  const doTestRoute = async () => {
    const wsFiles = snapshotFiles();
    const persona = personaSelect?.value || attrPersona || 'admin';
    const parsed = parseHttpRequestString(pathInput?.value || '', inferDefaultRoutePath(files));
    outPane.hidden = false;
    outPane.innerHTML = `<div class="tut-platform-pg__muted">Tracing AppRouter route ${escapeHtml(parsed.method)} ${escapeHtml(parsed.path)} as ${escapeHtml(persona)}…</div>`;
    try {
      const wasm = await loadPlatformWasm();
      const res = JSON.parse(
        wasm.runPlatformSimJson(
          JSON.stringify({
            files: wsFiles,
            routeRequest: { method: parsed.method, path: parsed.path, persona },
            context: buildPersonaContext(persona),
          }),
        ),
      );
      outPane.innerHTML = renderPlatformSimOutput(res);
      updateHighlight();
    } catch (err: any) {
      outPane.innerHTML = `<div class="tut-platform-pg__diag is-error">AppRouter route trace failed: ${escapeHtml(err?.message || String(err))}</div>`;
    }
  };

  const doLintMta = async () => {
    const wsFiles = snapshotFiles();
    const persona = personaSelect?.value || attrPersona || 'admin';
    outPane.hidden = false;
    outPane.innerHTML =
      '<div class="tut-platform-pg__muted">Validating mta.yaml & building dependency graph…</div>';
    try {
      const wasm = await loadPlatformWasm();
      const res = JSON.parse(
        wasm.runPlatformSimJson(
          JSON.stringify({
            files: wsFiles,
            commands: ['mbt validate'],
            context: buildPersonaContext(persona),
          }),
        ),
      );
      outPane.innerHTML = renderPlatformSimOutput(res);
      updateHighlight();
    } catch (err: any) {
      outPane.innerHTML = `<div class="tut-platform-pg__diag is-error">MTA validation failed: ${escapeHtml(err?.message || String(err))}</div>`;
    }
  };

  runBtn.addEventListener('click', () => void doRun());
  compileCdsBtn.addEventListener('click', () => void doCompileCds());
  testRouteBtn.addEventListener('click', () => void doTestRoute());
  lintMtaBtn.addEventListener('click', () => void doLintMta());

  openIdeBtn.addEventListener('click', async () => {
    files[activeIdx].content = editor.value;
    const reqStr =
      runtime === 'cap' || runtime === 'mesh'
        ? `${methodSelect?.value || 'GET'} ${pathInput?.value || ''}`.trim()
        : runtime === 'platform'
          ? (pathInput?.value || '').trim()
          : undefined;
    const hash = await encodePlatformIdeHash({
      runtime,
      title,
      active: files[activeIdx].name,
      request: reqStr || undefined,
      command: commandInput?.value.trim() || undefined,
      persona: personaSelect?.value || attrPersona || undefined,
      files,
    });
    window.open(`/platform-playground/#${hash}`, '_blank', 'noopener');
  });

  const handleEnterRun = (ev: KeyboardEvent) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      void doRun();
    }
  };
  pathInput?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      if (runtime === 'platform') {
        void doTestRoute();
      } else {
        void doRun();
      }
    }
  });
  commandInput?.addEventListener('keydown', handleEnterRun);

  editor.addEventListener('keydown', (ev) => {
    if (ev.key === 'F9') {
      ev.preventDefault();
      void doRun();
    } else if (ev.key === 'Tab') {
      ev.preventDefault();
      const start = editor.selectionStart;
      const end = editor.selectionEnd;
      editor.value = editor.value.slice(0, start) + '  ' + editor.value.slice(end);
      editor.selectionStart = editor.selectionEnd = start + 2;
      updateHighlight();
    }
  });

  root.append(header, bar, tabs, editorWrap, outPane);
}

function initAllPlatformPlaygrounds(): void {
  const nodes = document.querySelectorAll<HTMLElement>('[data-platform-playground]');
  if (nodes.length === 0) return;
  nodes.forEach(hydratePlatformPlayground);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAllPlatformPlaygrounds);
  } else {
    initAllPlatformPlaygrounds();
  }
}
