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

interface PlatformWasmApi {
  runCapWorkspaceJson(req: string): string;
  compileCapCdsJson(req: string): string;
  runPythonWorkspaceJson(req: string): string;
  runPlatformSimJson(req: string): string;
  runMeshRequestJson(req: string): string;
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
  'btp', 'cf', 'cds', 'mbt', 'curl', 'jq', 'npm', 'npx', 'node', 'python', 'python3', 'pip',
  'echo', 'export', 'set', 'env',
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

function hydratePlatformPlayground(root: HTMLElement): void {
  const jsonEl = root.querySelector<HTMLScriptElement>('script.tut-platform-playground-files');
  if (!jsonEl) return;

  let files: PlatformPlaygroundFile[] = [];
  try {
    files = JSON.parse(jsonEl.textContent || '[]');
  } catch {
    return;
  }
  if (!Array.isArray(files) || files.length === 0) return;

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
