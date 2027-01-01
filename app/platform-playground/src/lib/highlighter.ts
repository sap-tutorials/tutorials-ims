import type { HighlightSpan } from '../types/platform';

const KEYWORDS: Record<string, Set<string>> = {
  cds: new Set([
    'namespace', 'using', 'from', 'as', 'entity', 'service', 'aspect', 'type', 'extend',
    'annotate', 'with', 'key', 'projection', 'on', 'action', 'function', 'returns', 'array',
    'of', 'Association', 'Composition', 'to', 'many', 'one', 'where', 'not', 'null', 'default',
    'readonly', 'virtual', 'localized', 'managed', 'cuid', 'true', 'false',
  ]),
  js: new Set([
    'const', 'let', 'var', 'function', 'async', 'await', 'return', 'if', 'else', 'for', 'of',
    'in', 'while', 'switch', 'case', 'break', 'class', 'extends', 'new', 'this', 'import',
    'export', 'default', 'from', 'module', 'exports', 'require', 'try', 'catch', 'throw',
    'true', 'false', 'null', 'undefined', 'SELECT', 'INSERT', 'UPDATE', 'DELETE',
  ]),
  py: new Set([
    'import', 'from', 'as', 'def', 'class', 'return', 'if', 'elif', 'else', 'for', 'in',
    'while', 'with', 'try', 'except', 'finally', 'raise', 'pass', 'break', 'continue',
    'and', 'or', 'not', 'is', 'None', 'True', 'False', 'lambda', 'async', 'await', 'yield',
  ]),
  sh: new Set([
    'btp', 'cf', 'mbt', 'cds', 'npm', 'curl', 'echo', 'export', 'set', 'if', 'then', 'fi',
  ]),
};

const TYPES = new Set([
  'Integer', 'String', 'Decimal', 'Boolean', 'UUID', 'Date', 'DateTime', 'Timestamp',
  'LargeString', 'Currency', 'Country', 'REAL_VECTOR', 'NVARCHAR', 'INTEGER', 'DECIMAL',
  'dict', 'list', 'str', 'int', 'float', 'bool',
]);

function detectLang(fileName: string): 'cds' | 'js' | 'py' | 'yaml' | 'json' | 'sh' | 'csv' {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.cds')) return 'cds';
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.ts')) return 'js';
  if (lower.endsWith('.py')) return 'py';
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return 'yaml';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.sh')) return 'sh';
  return 'csv';
}

/**
 * Deterministic client-side syntax highlighter used instantly while WASM loads or
 * when `highlightSourceJson` returns empty spans.
 */
export function fallbackHighlight(fileName: string, content: string): HighlightSpan[] {
  const lang = detectLang(fileName);
  const spans: HighlightSpan[] = [];
  if (lang === 'csv') return spans;

  const kwSet = KEYWORDS[lang];
  const regex =
    lang === 'json'
      ? /("(?:\\.|[^"\\])*")\s*:|("(?:\\.|[^"\\])*")|\b(true|false|null)\b|\b(-?\d+(?:\.\d+)?)\b/g
      : lang === 'yaml'
      ? /(#[^\n]*)|^(\s*[A-Za-z0-9_.-]+)(?=:)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\b(true|false|null)\b|\b(-?\d+(?:\.\d+)?)\b/gm
      : /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*)|(@[A-Za-z0-9_.-]+)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\b(\d+(?:\.\d+)?)\b|\b([A-Za-z_][A-Za-z0-9_]*)\b/g;

  let m: RegExpExecArray | null;
  while ((m = regex.exec(content)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    if (lang === 'json') {
      if (m[1]) {
        spans.push({ startUtf16: start, endUtf16: start + m[1].length, kind: 'definition' });
      } else if (m[2]) {
        spans.push({ startUtf16: start, endUtf16: end, kind: 'string' });
      } else if (m[3]) {
        spans.push({ startUtf16: start, endUtf16: end, kind: 'keyword' });
      } else if (m[4]) {
        spans.push({ startUtf16: start, endUtf16: end, kind: 'number' });
      }
    } else if (lang === 'yaml') {
      if (m[1]) spans.push({ startUtf16: start, endUtf16: end, kind: 'comment' });
      else if (m[2]) spans.push({ startUtf16: start, endUtf16: end, kind: 'definition' });
      else if (m[3]) spans.push({ startUtf16: start, endUtf16: end, kind: 'string' });
      else if (m[4]) spans.push({ startUtf16: start, endUtf16: end, kind: 'keyword' });
      else if (m[5]) spans.push({ startUtf16: start, endUtf16: end, kind: 'number' });
    } else {
      if (m[1]) {
        if ((lang === 'js' || lang === 'cds') && m[1].startsWith('#')) continue;
        if ((lang === 'py' || lang === 'sh') && m[1].startsWith('/')) continue;
        spans.push({ startUtf16: start, endUtf16: end, kind: 'comment' });
      } else if (m[2]) {
        spans.push({ startUtf16: start, endUtf16: end, kind: 'annotation' });
      } else if (m[3]) {
        spans.push({ startUtf16: start, endUtf16: end, kind: 'string' });
      } else if (m[4]) {
        spans.push({ startUtf16: start, endUtf16: end, kind: 'number' });
      } else if (m[5]) {
        const word = m[5];
        if (kwSet?.has(word)) {
          spans.push({ startUtf16: start, endUtf16: end, kind: 'keyword' });
        } else if (TYPES.has(word)) {
          spans.push({ startUtf16: start, endUtf16: end, kind: 'type' });
        }
      }
    }
  }

  return spans;
}
