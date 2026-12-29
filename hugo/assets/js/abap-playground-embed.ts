// hugo/assets/js/abap-playground-embed.ts
//
// Zero-overhead inline ABAP Cloud & CDS WebAssembly Playground island (`[data-abap-playground]`).
// - No-ops immediately on tutorial pages without `[data-abap-playground]`.
// - Provides instant zero-WASM syntax highlighting (ABAP / CDS / BDEF) on initial render via a
//   synchronized highlight backdrop behind the editable `<textarea>`, and seamlessly upgrades
//   to compiler-backed `wasm.highlightSourceJson` once WASM has been loaded by user interaction.
// - Defers downloading `/vendor/abap-wasm/abap_cloud_wasm_bg.wasm` until the learner clicks
//   Run (F9), Data Preview (F8), or Pretty Printer (Shift+F1).
// - Supports multi-file tabs (.ddls.asddls / .bdef.asbdef / .abap) and 1-click
//   "Open in Full IDE" (`/abap-playground/#ws=z...`) carrying live edits across!

export interface PlaygroundFile {
  name: string;
  lang?: string;
  content: string;
}

export interface HighlightSpan {
  startUtf16: number;
  endUtf16: number;
  kind: string;
}

interface WasmApi {
  runWorkspaceJson(req: string): string;
  previewEntityJson(req: string): string;
  formatSourceJson(req: string): string;
  highlightSourceJson?(req: string): string;
}

let wasmPromise: Promise<WasmApi> | null = null;
let loadedWasm: WasmApi | null = null;

function loadAbapWasm(): Promise<WasmApi> {
  if (!wasmPromise) {
    wasmPromise = (async () => {
      const wasmJsUrl = new URL('/vendor/abap-wasm/abap_cloud_wasm.js', window.location.origin).href;
      const wasmBinUrl = '/vendor/abap-wasm/abap_cloud_wasm_bg.wasm';
      // Runtime URL prevents esbuild from bundling the WASM glue (stays 100% lazy)
      // while avoiding dynamic Function-constructor evaluation blocked by strict CSP (`script-src 'self' 'wasm-unsafe-eval'`).
      const mod: any = await import(/* @vite-ignore */ wasmJsUrl);
      await mod.default(wasmBinUrl);
      loadedWasm = mod as WasmApi;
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

const ABAP_KEYWORDS = new Set([
  'ACTION', 'ADD', 'ALIAS', 'ALL', 'AND', 'ANY', 'APPEND', 'AS', 'ASCENDING', 'ASSERT',
  'ASSIGNING', 'AT', 'AUTHORIZATION', 'BEGIN', 'BEHAVIOR', 'BETWEEN', 'BY', 'CALL', 'CASE',
  'CAST', 'CATCH', 'CHANGES', 'CHANGING', 'CHECK', 'CLASS', 'CLASS-DATA', 'CLASS-METHODS',
  'CLEAR', 'COMMIT', 'COMPARING', 'COMPATIBLE', 'COND', 'CONSTANTS', 'CONTAINING', 'CONV',
  'CORRESPONDING', 'CREATE', 'DATA', 'DECIMALS', 'DEEP', 'DEFAULT', 'DEFINE', 'DEFINITION',
  'DELETE', 'DESCENDING', 'DETERMINATION', 'DETERMINE', 'DISCARDING', 'DISTINCT', 'DO',
  'DUPLICATES', 'ELSE', 'ELSEIF', 'EMPTY', 'END', 'ENDCASE', 'ENDCLASS', 'ENDDO', 'ENDIF',
  'ENDLOOP', 'ENDMETHOD', 'ENDTRY', 'ENDWHILE', 'ENTITIES', 'ENTITY', 'EQ', 'EXACT', 'EXCEPT',
  'EXECUTE', 'EXPORTING', 'FAILED', 'FALSE', 'FEATURES', 'FIELD', 'FIELD-SYMBOL', 'FIELDS',
  'FILTER', 'FINAL', 'FOR', 'FREE', 'FROM', 'GE', 'GLOBAL', 'GROUP', 'GT', 'HARMLESS',
  'HASHED', 'HAVING', 'IF', 'IMPLEMENTATION', 'IMPORTING', 'IN', 'INHERITING', 'INIT',
  'INITIAL', 'INNER', 'INSERT', 'INSTANCE', 'INTERFACES', 'INTO', 'IS', 'JOIN', 'JSON', 'KEY',
  'LE', 'LEFT', 'LENGTH', 'LET', 'LEVEL', 'LIKE', 'LINK', 'LOCAL', 'LOCK', 'LOOP', 'LT',
  'MANAGED', 'MAPPED', 'MAPPING', 'MASTER', 'METHOD', 'METHODS', 'MODE', 'MODIFY', 'MOVE',
  'NE', 'NEW', 'NEXT', 'NOT', 'NUMBERING', 'OF', 'ON', 'OPTIONS', 'OR', 'ORDER', 'OUTER',
  'OVER', 'PARAMETER', 'PARTITION', 'PERSISTENT', 'PRIVATE', 'PROTECTED', 'PUBLIC', 'RAISE',
  'RAISING', 'RANGE', 'READ', 'READONLY', 'REDUCE', 'REF', 'REPORT', 'REPORTED', 'REQUEST',
  'RESPONSE', 'RESPONSES', 'RESULT', 'RETURNING', 'RISK', 'ROLLBACK', 'ROWS', 'SAVE',
  'SECTION', 'SELECT', 'SET', 'SHORT', 'SINGLE', 'SORT', 'SORTED', 'SOURCE', 'SPACE',
  'STANDARD', 'STRICT', 'STRUCTURE', 'SWITCH', 'TABLE', 'TESTING', 'THEN', 'TO',
  'TRANSFORMATION', 'TRUE', 'TRY', 'TYPE', 'TYPES', 'UNION', 'UNIQUE', 'UNMANAGED', 'UP',
  'UPDATE', 'USING', 'VALIDATE', 'VALIDATION', 'VALUE', 'WHEN', 'WHERE', 'WHILE', 'WITH',
  'WORK', 'WRITE', 'ABAP_TRUE', 'ABAP_FALSE',
]);

const ABAP_BUILTIN_TYPES = new Set([
  'I', 'P', 'C', 'N', 'D', 'T', 'F', 'B', 'X', 'STRING', 'XSTRING', 'INT1', 'INT2', 'INT4',
  'INT8', 'DECFLOAT16', 'DECFLOAT34', 'UTCLONG', 'ABAP_BOOL',
]);

const ABAP_FUNCTIONS = new Set([
  'ROW_NUMBER', 'RANK', 'DENSE_RANK', 'SUM', 'COUNT', 'AVG', 'MIN', 'MAX',
  'CURRENCY_CONVERSION', 'UNIT_CONVERSION', 'COALESCE', 'LINES', 'LINE_EXISTS', 'XSDBOOL',
  'CONDENSE', 'STRLEN', 'TO_UPPER', 'TO_LOWER', 'ROUND', 'SUBSTRING', 'CONCAT',
  'NEW_MESSAGE_WITH_TEXT',
]);

const CDS_KEYWORDS = new Set([
  'ALL', 'AND', 'ANNOTATE', 'AS', 'ASPECT', 'ASSOCIATION', 'BY', 'CASE', 'CAST',
  'COMPOSITION', 'CONDITIONS', 'CONTRACT', 'DEFINE', 'DISTINCT', 'ELSE', 'END', 'ENTITY',
  'EXPOSE', 'FALSE', 'FROM', 'GRANT', 'GROUP', 'HAVING', 'INNER', 'JOIN', 'KEY', 'LEFT',
  'LOCALIZED', 'NOT', 'NULL', 'OF', 'ON', 'OR', 'OUTER', 'PARAMETERS', 'PARENT', 'PFCG_AUTH',
  'PROJECTION', 'PROVIDER', 'REDIRECTED', 'ROLE', 'ROOT', 'SELECT', 'SERVICE', 'TABLE',
  'THEN', 'TO', 'TRANSACTIONAL_QUERY', 'TRUE', 'UNION', 'VIEW', 'WHEN', 'WHERE', 'WITH',
]);

const BDEF_KEYWORDS = new Set([
  'ACTION', 'ACTIVATE', 'ALIAS', 'ASSOCIATION', 'AUTHORIZATION', 'BEHAVIOR', 'BY', 'CLASS',
  'CREATE', 'DEFINE', 'DELETE', 'DEPENDENT', 'DETERMINATION', 'DETERMINE', 'DISCARD', 'DRAFT',
  'EARLY', 'EDIT', 'EFFECTS', 'ETAG', 'EXTENSIBLE', 'FACTORY', 'FEATURES', 'FIELD', 'FOR',
  'GLOBAL', 'IMPLEMENTATION', 'IN', 'INSTANCE', 'INTERNAL', 'LATE', 'LOCK', 'MANAGED',
  'MANDATORY', 'MAPPING', 'MASTER', 'MODIFY', 'NUMBERING', 'ON', 'OPTIMIZED', 'PARAMETER',
  'PERSISTENT', 'PREPARE', 'PROJECTION', 'READONLY', 'RESULT', 'RESUME', 'SAVE', 'SELF',
  'SIDE', 'STATIC', 'STRICT', 'TABLE', 'TOTAL', 'UNIQUE', 'UNMANAGED', 'UPDATE', 'USE',
  'VALIDATION', 'WITH',
]);

type SourceLang = 'abap' | 'cds' | 'bdef';

function detectSourceLang(fileName: string): SourceLang {
  const low = (fileName || '').toLowerCase();
  if (low.endsWith('.bdef.asbdef') || low.endsWith('.asbdef') || low.endsWith('.bdef')) {
    return 'bdef';
  }
  if (
    low.endsWith('.ddls.asddls') ||
    low.endsWith('.asddls') ||
    low.endsWith('.ddlx.asddlxs') ||
    low.endsWith('.asddlxs') ||
    low.endsWith('.dcls.asdcls') ||
    low.endsWith('.asdcls') ||
    low.endsWith('.srvd.srvdsrv') ||
    low.endsWith('.srvdsrv') ||
    low.endsWith('.tabl.abap') ||
    low.endsWith('.cds')
  ) {
    return 'cds';
  }
  return 'abap';
}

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

function highlightAbap(content: string): string {
  const out: string[] = [];
  const len = content.length;
  let i = 0;
  let atLineStart = true;
  let prevKeyword = '';

  const isIdentStart = (ch: string) => /[A-Za-z_/%]/.test(ch);
  const isIdentChar = (ch: string) => /[A-Za-z0-9_/%~-]/.test(ch);

  while (i < len) {
    const ch = content[i];

    if (ch === '\n') {
      out.push('\n');
      i++;
      atLineStart = true;
      continue;
    }

    if (ch === ' ' || ch === '\t' || ch === '\r') {
      let j = i + 1;
      while (j < len && (content[j] === ' ' || content[j] === '\t' || content[j] === '\r')) j++;
      out.push(content.slice(i, j));
      i = j;
      continue;
    }

    // Full-line '*' comment at column 0
    if (atLineStart && ch === '*') {
      let j = i + 1;
      while (j < len && content[j] !== '\n') j++;
      out.push(wrapTok('comment', content.slice(i, j)));
      i = j;
      atLineStart = false;
      continue;
    }

    atLineStart = false;

    // Inline '"' comment
    if (ch === '"') {
      let j = i + 1;
      while (j < len && content[j] !== '\n') j++;
      out.push(wrapTok('comment', content.slice(i, j)));
      i = j;
      continue;
    }

    // Single-quoted literal '...'
    if (ch === "'") {
      let j = i + 1;
      while (j < len && content[j] !== '\n') {
        if (content[j] === "'") {
          if (content[j + 1] === "'") {
            j += 2;
            continue;
          }
          j++;
          break;
        }
        j++;
      }
      out.push(wrapTok('string', content.slice(i, j)));
      i = j;
      prevKeyword = '';
      continue;
    }

    // Backtick string literal `...`
    if (ch === '`') {
      let j = i + 1;
      while (j < len && content[j] !== '\n') {
        if (content[j] === '`') {
          if (content[j + 1] === '`') {
            j += 2;
            continue;
          }
          j++;
          break;
        }
        j++;
      }
      out.push(wrapTok('string', content.slice(i, j)));
      i = j;
      prevKeyword = '';
      continue;
    }

    // String template |...{ expr }...|
    if (ch === '|') {
      let j = i + 1;
      let segStart = i;
      while (j < len && content[j] !== '\n') {
        if (content[j] === '\\' && j + 1 < len) {
          j += 2;
          continue;
        }
        if (content[j] === '{') {
          out.push(wrapTok('string', content.slice(segStart, j)));
          let depth = 1;
          let k = j + 1;
          while (k < len && content[k] !== '\n' && depth > 0) {
            if (content[k] === '{') depth++;
            else if (content[k] === '}') depth--;
            k++;
          }
          out.push(wrapTok('operator', '{'));
          const innerEnd = depth === 0 ? k - 1 : k;
          out.push(highlightAbap(content.slice(j + 1, innerEnd)));
          if (depth === 0) out.push(wrapTok('operator', '}'));
          j = k;
          segStart = j;
          continue;
        }
        if (content[j] === '|') {
          j++;
          break;
        }
        j++;
      }
      if (j > segStart) {
        out.push(wrapTok('string', content.slice(segStart, j)));
      }
      i = j;
      prevKeyword = '';
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[0-9.]/.test(content[j])) {
        if (content[j] === '.' && !/[0-9]/.test(content[j + 1] || '')) break;
        j++;
      }
      out.push(wrapTok('number', content.slice(i, j)));
      i = j;
      prevKeyword = '';
      continue;
    }

    // Host variable prefix `@` or CTE `+name`
    if (ch === '@' || (ch === '+' && /[A-Za-z_]/.test(content[i + 1] || ''))) {
      out.push(wrapTok('operator', ch));
      i++;
      continue;
    }

    // Field symbols `<...>`
    if (ch === '<' && /[A-Za-z_]/.test(content[i + 1] || '')) {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_]/.test(content[j])) j++;
      if (content[j] === '>') {
        j++;
        out.push(wrapTok('variable_special', content.slice(i, j)));
        i = j;
        prevKeyword = '';
        continue;
      }
    }

    // Identifiers, keywords, typed literals, special variables
    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < len && isIdentChar(content[j])) {
        // Stop before object/class/component arrows `->` / `=>`
        if (content[j] === '-' && content[j + 1] === '>') break;
        // Keep hyphenated keywords (`CLASS-METHODS`, `FIELD-SYMBOL`, `CLASS-DATA`) and `sy-*` intact;
        // stop at `-` for structure component access (`invoice-net_amount`) so each side colors cleanly.
        if (content[j] === '-') {
          const head = content.slice(i, j).toUpperCase();
          const restMatch = content.slice(j + 1).match(/^[A-Za-z_][A-Za-z0-9_]*/);
          const compound = restMatch ? `${head}-${restMatch[0].toUpperCase()}` : '';
          if (head !== 'SY' && !ABAP_KEYWORDS.has(compound)) break;
        }
        j++;
      }
      const word = content.slice(i, j);
      const upper = word.toUpperCase();

      // ABAP 2611 Typed Literal prefix (`string`...``, `d`...``, `p`...``, `t`...``, `c`...``, `b`...``)
      if (content[j] === '`' && ABAP_BUILTIN_TYPES.has(upper)) {
        out.push(wrapTok('type', word));
        i = j;
        prevKeyword = '';
        continue;
      }

      if (word.startsWith('%') || upper.startsWith('SY-')) {
        out.push(wrapTok('variable_special', word));
        prevKeyword = '';
      } else if (ABAP_KEYWORDS.has(upper) && !(prevKeyword === 'TYPE' && ABAP_BUILTIN_TYPES.has(upper))) {
        out.push(wrapTok('keyword', word));
        prevKeyword = upper;
      } else if (
        prevKeyword === 'CLASS' ||
        prevKeyword === 'METHOD' ||
        prevKeyword === 'METHODS' ||
        prevKeyword === 'CLASS-METHODS' ||
        prevKeyword === 'INTERFACES'
      ) {
        out.push(wrapTok('definition', word));
        prevKeyword = '';
      } else if (prevKeyword === 'TYPE' || prevKeyword === 'TYPES' || prevKeyword === 'REF' || prevKeyword === 'OF') {
        out.push(wrapTok('type', word));
        prevKeyword = '';
      } else if (ABAP_FUNCTIONS.has(upper) && content.slice(j).match(/^\s*\(/)) {
        out.push(wrapTok('function', word));
        prevKeyword = '';
      } else if (content[j] === '(') {
        out.push(wrapTok('function', word));
        prevKeyword = '';
      } else if (word.startsWith('/')) {
        out.push(wrapTok('type', word));
        prevKeyword = '';
      } else {
        out.push(wrapTok('variable', word));
        prevKeyword = '';
      }
      i = j;
      continue;
    }

    // Multi-char operators
    const two = content.slice(i, i + 2);
    if (two === '->' || two === '=>' || two === '>=' || two === '<=' || two === '<>' || two === '+=' || two === '-=') {
      out.push(wrapTok('operator', two));
      i += 2;
      prevKeyword = '';
      continue;
    }

    if (/[=<>+\-*/#(),.:~\\[\]]/.test(ch)) {
      out.push(wrapTok('operator', ch));
      i++;
      if (ch !== '(') prevKeyword = '';
      continue;
    }

    out.push(escapeHtml(ch));
    i++;
  }

  return out.join('');
}

function highlightCdsOrBdef(content: string, lang: 'cds' | 'bdef'): string {
  const kwSet = lang === 'bdef' ? BDEF_KEYWORDS : CDS_KEYWORDS;
  const out: string[] = [];
  const len = content.length;
  let i = 0;

  while (i < len) {
    const ch = content[i];

    if (ch === '\n' || ch === ' ' || ch === '\t' || ch === '\r') {
      let j = i + 1;
      while (j < len && (content[j] === '\n' || content[j] === ' ' || content[j] === '\t' || content[j] === '\r')) j++;
      out.push(content.slice(i, j));
      i = j;
      continue;
    }

    // Line comment `// ...`
    if (ch === '/' && content[i + 1] === '/') {
      let j = i + 2;
      while (j < len && content[j] !== '\n') j++;
      out.push(wrapTok('comment', content.slice(i, j)));
      i = j;
      continue;
    }

    // Block comment `/* ... */`
    if (ch === '/' && content[i + 1] === '*') {
      const end = content.indexOf('*/', i + 2);
      const j = end === -1 ? len : end + 2;
      out.push(wrapTok('comment', content.slice(i, j)));
      i = j;
      continue;
    }

    // Single-quoted string
    if (ch === "'") {
      let j = i + 1;
      while (j < len && content[j] !== '\n') {
        if (content[j] === "'") {
          if (content[j + 1] === "'") {
            j += 2;
            continue;
          }
          j++;
          break;
        }
        j++;
      }
      out.push(wrapTok('string', content.slice(i, j)));
      i = j;
      continue;
    }

    // CDS Annotation `@Annotation.path`
    if (ch === '@') {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_.]/.test(content[j])) j++;
      out.push(wrapTok('annotation', content.slice(i, j)));
      i = j;
      continue;
    }

    // CDS Enum `#NOT_REQUIRED`
    if (ch === '#') {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_]/.test(content[j])) j++;
      out.push(wrapTok('enum', content.slice(i, j)));
      i = j;
      continue;
    }

    // Special `$projection`, `$self`, `$session`
    if (ch === '$') {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_]/.test(content[j])) j++;
      out.push(wrapTok('variable_special', content.slice(i, j)));
      i = j;
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[0-9.]/.test(content[j])) {
        if (content[j] === '.' && !/[0-9]/.test(content[j + 1] || '')) break;
        j++;
      }
      out.push(wrapTok('number', content.slice(i, j)));
      i = j;
      continue;
    }

    // Identifiers & keywords
    if (/[A-Za-z_/]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_/]/.test(content[j])) j++;
      const word = content.slice(i, j);
      const upper = word.toUpperCase();
      if (kwSet.has(upper)) {
        out.push(wrapTok('keyword', word));
      } else if (word.startsWith('/')) {
        out.push(wrapTok('type', word));
      } else {
        out.push(wrapTok('variable', word));
      }
      i = j;
      continue;
    }

    if (/[=<>:;,.\-+*(){}[\]]/.test(ch)) {
      out.push(wrapTok('operator', ch));
      i++;
      continue;
    }

    out.push(escapeHtml(ch));
    i++;
  }

  return out.join('');
}

export function highlightSourceToHtml(fileName: string, content: string): string {
  const lang = detectSourceLang(fileName);
  if (lang === 'abap') return highlightAbap(content);
  return highlightCdsOrBdef(content, lang);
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

  const editorWrap = document.createElement('div');
  editorWrap.className = 'tut-abap-pg__editor-wrap';

  const highlightPre = document.createElement('pre');
  highlightPre.className = 'tut-abap-pg__highlight';
  highlightPre.setAttribute('aria-hidden', 'true');
  const highlightCode = document.createElement('code');
  highlightPre.appendChild(highlightCode);

  const editor = document.createElement('textarea');
  editor.className = 'tut-abap-pg__editor';
  editor.spellcheck = false;
  editor.setAttribute('autocomplete', 'off');
  editor.setAttribute('autocorrect', 'off');
  editor.setAttribute('autocapitalize', 'off');
  editor.setAttribute('aria-label', `${title} code editor`);
  editor.rows = Math.min(18, Math.max(6, files[0].content.split('\n').length));
  editor.value = files[0].content;

  editorWrap.append(highlightPre, editor);

  const outPane = document.createElement('div');
  outPane.className = 'tut-abap-pg__output';
  outPane.hidden = true;

  const syncScroll = () => {
    highlightPre.scrollTop = editor.scrollTop;
    highlightPre.scrollLeft = editor.scrollLeft;
  };

  let highlightSeq = 0;
  const updateHighlight = () => {
    const seq = ++highlightSeq;
    const fileName = files[activeIdx]?.name || 'snippet.abap';
    const text = editor.value;
    // Trailing newline ensures `<pre>` height matches `<textarea>` when text ends in `\n`
    const trailing = text.endsWith('\n') ? ' ' : '\n';

    if (loadedWasm && typeof loadedWasm.highlightSourceJson === 'function') {
      try {
        const res = JSON.parse(
          loadedWasm.highlightSourceJson(JSON.stringify({ fileName, content: text })),
        );
        if (seq === highlightSeq && Array.isArray(res.spans)) {
          highlightCode.innerHTML = renderWasmSpansToHtml(text, res.spans) + trailing;
          syncScroll();
          return;
        }
      } catch {
        // Fall through to lightweight JS highlighter
      }
    }

    highlightCode.innerHTML = highlightSourceToHtml(fileName, text) + trailing;
    syncScroll();
  };

  editor.addEventListener('input', updateHighlight);
  editor.addEventListener('scroll', syncScroll);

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
        editor.rows = Math.min(18, Math.max(6, editor.value.split('\n').length));
        renderTabs();
        updateHighlight();
      });
      tabs.appendChild(b);
    });
  };
  renderTabs();
  updateHighlight();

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
      updateHighlight();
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
      updateHighlight();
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
      updateHighlight();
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
      updateHighlight();
    }
  });

  root.append(header, tabs, editorWrap, outPane);
}

function initAllPlaygrounds(): void {
  const nodes = document.querySelectorAll<HTMLElement>('[data-abap-playground]');
  if (nodes.length === 0) return;
  nodes.forEach(hydratePlayground);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAllPlaygrounds);
  } else {
    initAllPlaygrounds();
  }
}
