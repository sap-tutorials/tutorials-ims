import type {
  DebugValueView,
  DocumentSymbol,
  SapMessageItem,
  SourceFile,
  SyState,
} from '../types/playground';

// ─── 1. AFF Object Classification & Explorer Metadata ────────────────────────

export type AffExplorerGroup = 'cds' | 'ddic' | 'service' | 'abap';

export interface AffClassification {
  badge: string;
  modeLabel: string;
  group: AffExplorerGroup;
  icon: string;
}

export function classifyAffFile(
  fileName: string,
  engineMode?: 'scratchpad' | 'adtClass'
): AffClassification {
  const low = fileName.toLowerCase();

  if (low.includes('.dtel.') || low.endsWith('.dtel')) {
    return { badge: 'DTEL', modeLabel: 'Data Element (DTEL)', group: 'ddic', icon: '🏷' };
  }
  if (low.includes('.doma.') || low.endsWith('.doma')) {
    return { badge: 'DOMA', modeLabel: 'Domain (DOMA)', group: 'ddic', icon: '◈' };
  }
  if (low.includes('.stru.') || low.endsWith('.asstru') || low.endsWith('.stru')) {
    return { badge: 'STRU', modeLabel: 'DDIC Structure (STRU)', group: 'ddic', icon: '▤' };
  }
  if (low.includes('.tabl.') || low.endsWith('.astabl') || low.endsWith('.tabl')) {
    return { badge: 'TABL', modeLabel: 'DDIC Table (TABL)', group: 'ddic', icon: '⊞' };
  }
  if (low.includes('.msag.') || low.endsWith('.msag')) {
    return { badge: 'MSAG', modeLabel: 'Message Class (MSAG)', group: 'ddic', icon: '✉' };
  }
  if (low.includes('.srvb.') || low.endsWith('.srvb')) {
    return { badge: 'SRVB', modeLabel: 'Service Binding (SRVB)', group: 'service', icon: '⇄' };
  }
  if (low.includes('.srvd') || low.endsWith('.srvdsrv')) {
    return { badge: 'SRVD', modeLabel: 'Service Definition (SRVD)', group: 'service', icon: '⚡' };
  }
  if (low.includes('.dcls') || low.endsWith('.asdcls') || low.endsWith('.dcl')) {
    return { badge: 'DCLS', modeLabel: 'Access Control (DCLS)', group: 'cds', icon: '🔒' };
  }
  if (low.includes('.ddlx') || low.endsWith('.asddlxs') || low.endsWith('.asddlx')) {
    return { badge: 'DDLX', modeLabel: 'Metadata Extension (DDLX)', group: 'cds', icon: '✦' };
  }
  if (low.includes('.bdef') || low.endsWith('.asbdef')) {
    return { badge: 'BDEF', modeLabel: 'RAP Behavior (BDEF)', group: 'cds', icon: '⚙' };
  }
  if (low.includes('.ddls') || low.endsWith('.asddls') || low.endsWith('.cds')) {
    return { badge: 'DDLS', modeLabel: 'ABAP CDS (DDLS)', group: 'cds', icon: '◇' };
  }
  if (low.includes('.intf.')) {
    return { badge: 'INTF', modeLabel: 'ABAP Interface (INTF)', group: 'abap', icon: '◎' };
  }
  if (low.includes('.clas.')) {
    return {
      badge: 'CLAS',
      modeLabel: engineMode === 'scratchpad' ? 'Scratchpad Mode' : 'Strict ADT Class',
      group: 'abap',
      icon: '◆',
    };
  }
  return {
    badge: 'ABAP',
    modeLabel: engineMode === 'scratchpad' ? 'Scratchpad Mode' : 'ABAP Source',
    group: 'abap',
    icon: '▸',
  };
}

// ─── 2. ABAP & CDS Code Folding Range Computation ────────────────────────────

const ABAP_FOLD_PAIRS: Array<[RegExp, RegExp]> = [
  [/^\s*CLASS\s+\S+\s+(DEFINITION|IMPLEMENTATION)\b/i, /^\s*ENDCLASS\b/i],
  [/^\s*INTERFACE\s+\S+/i, /^\s*ENDINTERFACE\b/i],
  [/^\s*METHOD\s+\S+/i, /^\s*ENDMETHOD\b/i],
  [/^\s*IF\b/i, /^\s*ENDIF\b/i],
  [/^\s*LOOP\b/i, /^\s*ENDLOOP\b/i],
  [/^\s*TRY\b/i, /^\s*ENDTRY\b/i],
  [/^\s*CASE\b/i, /^\s*ENDCASE\b/i],
  [/^\s*DO\b/i, /^\s*ENDDO\b/i],
  [/^\s*WHILE\b/i, /^\s*ENDWHILE\b/i],
];

/**
 * Computes a 0-based `{ fromLine, toLine }` fold range starting at `lineIndex0`
 * for ABAP block constructs (`CLASS`/`ENDCLASS`, `METHOD`/`ENDMETHOD`, `IF`/`ENDIF`,
 * `LOOP`/`ENDLOOP`, `TRY`/`ENDTRY`, `CASE`/`ENDCASE`) and `{ ... }` CDS/BDEF/JSON blocks.
 */
export function computeAbapCdsFoldRange(
  docLines: string[],
  lineIndex0: number
): { fromLine: number; toLine: number } | null {
  if (lineIndex0 < 0 || lineIndex0 >= docLines.length) return null;
  const line = docLines[lineIndex0];
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('*') || trimmed.startsWith('"') || trimmed.startsWith('//')) {
    return null;
  }

  // 1. Check ABAP keyword block pairs
  for (const [openRe, closeRe] of ABAP_FOLD_PAIRS) {
    if (openRe.test(line)) {
      if (closeRe.test(line)) return null; // Single-line e.g. CLASS x DEFINITION. ENDCLASS.
      let depth = 1;
      for (let i = lineIndex0 + 1; i < docLines.length; i++) {
        const cur = docLines[i];
        const ct = cur.trim();
        if (ct.startsWith('*') || ct.startsWith('"')) continue;
        if (openRe.test(cur) && !closeRe.test(cur)) {
          depth++;
        } else if (closeRe.test(cur)) {
          depth--;
          if (depth === 0) {
            return i > lineIndex0 ? { fromLine: lineIndex0, toLine: i } : null;
          }
        }
      }
      return null;
    }
  }

  // 2. Check `{ ... }` CDS / BDEF / TABL / STRU / DCL / SRVD / JSON blocks
  let netBraces = 0;
  let sawOpen = false;
  for (const ch of line) {
    if (ch === '{') {
      netBraces++;
      sawOpen = true;
    } else if (ch === '}') {
      netBraces--;
    }
  }
  if (sawOpen && netBraces > 0) {
    let depth = netBraces;
    for (let i = lineIndex0 + 1; i < docLines.length; i++) {
      for (const ch of docLines[i]) {
        if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          if (depth === 0) {
            return i > lineIndex0 ? { fromLine: lineIndex0, toLine: i } : null;
          }
        }
      }
    }
  }

  return null;
}

// ─── 3. Client-Side Document Symbols Fallback ────────────────────────────────

export function extractDocumentSymbolsFallback(
  fileName: string,
  content: string
): DocumentSymbol[] {
  const low = fileName.toLowerCase();
  const lines = content.split(/\r?\n/);
  const out: DocumentSymbol[] = [];

  if (low.endsWith('.json')) {
    try {
      const parsed = JSON.parse(content) as Record<string, unknown>;
      const stem = fileName.replace(/\.[^.]+\.json$/i, '').toUpperCase();
      const desc =
        (parsed.header as Record<string, unknown> | undefined)?.description as string | undefined;
      out.push({
        name: stem,
        kind: low.includes('.msag.')
          ? 'message'
          : low.includes('.srvb.')
          ? 'service'
          : 'type',
        line: 1,
        column: 1,
        detail: desc,
      });
      if (Array.isArray(parsed.messages)) {
        for (const msg of parsed.messages as Array<{ number?: string; text?: string }>) {
          if (!msg?.number) continue;
          const idx = lines.findIndex((l) => l.includes(`"${msg.number}"`));
          out.push({
            name: `MSG ${msg.number}`,
            kind: 'message',
            line: idx >= 0 ? idx + 1 : 1,
            column: 1,
            detail: msg.text,
            containerName: stem,
          });
        }
      }
      if (Array.isArray(parsed.services)) {
        for (const srv of parsed.services as Array<{ serviceDefinition?: string }>) {
          if (!srv?.serviceDefinition) continue;
          const idx = lines.findIndex((l) => l.includes(srv.serviceDefinition!));
          out.push({
            name: srv.serviceDefinition,
            kind: 'service',
            line: idx >= 0 ? idx + 1 : 1,
            column: 1,
            containerName: stem,
          });
        }
      }
    } catch {
      // Ignore partial JSON while editing
    }
    return out;
  }

  let currentContainer: string | undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('*') || trimmed.startsWith('"') || trimmed.startsWith('//')) {
      continue;
    }
    const lineNo = i + 1;

    // ABAP CLASS / INTERFACE / METHOD / TYPES / CONSTANTS
    let m = line.match(/^\s*CLASS\s+([a-zA-Z0-9_/]+)\s+(DEFINITION|IMPLEMENTATION)\b/i);
    if (m) {
      currentContainer = m[1];
      out.push({
        name: m[1],
        kind: 'class',
        line: lineNo,
        column: (m.index ?? 0) + 1,
        detail: m[2].toUpperCase(),
      });
      continue;
    }
    if (/^\s*ENDCLASS\b/i.test(line)) {
      currentContainer = undefined;
      continue;
    }
    m = line.match(/^\s*INTERFACE\s+([a-zA-Z0-9_/]+)/i);
    if (m) {
      currentContainer = m[1];
      out.push({ name: m[1], kind: 'interface', line: lineNo, column: 1 });
      continue;
    }
    m = line.match(/^\s*METHOD\s+([a-zA-Z0-9_~/>-]+)/i);
    if (m) {
      out.push({
        name: m[1],
        kind: 'method',
        line: lineNo,
        column: line.indexOf(m[1]) + 1,
        containerName: currentContainer,
      });
      continue;
    }
    m = line.match(/^\s*TYPES:?\s+(?:BEGIN\s+OF\s+)?([a-zA-Z0-9_/]+)/i);
    if (m && !/^END$/i.test(m[1])) {
      out.push({
        name: m[1],
        kind: 'type',
        line: lineNo,
        column: line.indexOf(m[1]) + 1,
        containerName: currentContainer,
      });
      continue;
    }

    // CDS / DDIC / BDEF / SRVD / DCL / DDLX
    m = line.match(/^\s*define\s+(?:root\s+)?table\s+entity\s+([a-zA-Z0-9_/]+)/i);
    if (m) {
      currentContainer = m[1];
      out.push({ name: m[1], kind: 'table', line: lineNo, column: 1, detail: 'Table Entity' });
      continue;
    }
    m = line.match(/^\s*define\s+(?:root\s+)?(?:custom\s+|abstract\s+)?(?:view\s+)?entity\s+([a-zA-Z0-9_/]+)/i);
    if (m) {
      currentContainer = m[1];
      out.push({ name: m[1], kind: 'view', line: lineNo, column: 1, detail: 'CDS Entity' });
      continue;
    }
    m = line.match(/^\s*define\s+type\s+([a-zA-Z0-9_/]+)/i);
    if (m) {
      out.push({ name: m[1], kind: 'type', line: lineNo, column: 1, detail: 'CDS Type' });
      continue;
    }
    m = line.match(/^\s*define\s+table\s+([a-zA-Z0-9_/]+)/i);
    if (m) {
      currentContainer = m[1];
      out.push({ name: m[1], kind: 'table', line: lineNo, column: 1, detail: 'DDIC Table' });
      continue;
    }
    m = line.match(/^\s*define\s+structure\s+([a-zA-Z0-9_/]+)/i);
    if (m) {
      currentContainer = m[1];
      out.push({ name: m[1], kind: 'type', line: lineNo, column: 1, detail: 'DDIC Structure' });
      continue;
    }
    m = line.match(/^\s*define\s+behavior\s+for\s+([a-zA-Z0-9_/]+)(?:\s+alias\s+([a-zA-Z0-9_]+))?/i);
    if (m) {
      currentContainer = m[2] || m[1];
      out.push({
        name: m[2] ? `${m[1]} (${m[2]})` : m[1],
        kind: 'behavior',
        line: lineNo,
        column: 1,
        detail: 'BDEF Behavior',
      });
      continue;
    }
    m = line.match(/^\s*(?:static\s+|factory\s+|internal\s+)*action\s+(?:\([^)]*\)\s+)?([a-zA-Z0-9_]+)/i);
    if (m && (low.includes('.bdef') || low.endsWith('.asbdef'))) {
      out.push({
        name: m[1],
        kind: 'action',
        line: lineNo,
        column: line.indexOf(m[1]) + 1,
        containerName: currentContainer,
      });
      continue;
    }
    m = line.match(/^\s*(?:static\s+|internal\s+)*function\s+(?:\([^)]*\)\s+)?([a-zA-Z0-9_]+)/i);
    if (m && (low.includes('.bdef') || low.endsWith('.asbdef'))) {
      out.push({
        name: m[1],
        kind: 'function',
        line: lineNo,
        column: line.indexOf(m[1]) + 1,
        containerName: currentContainer,
      });
      continue;
    }
    m = line.match(/^\s*determination\s+([a-zA-Z0-9_]+)/i);
    if (m && (low.includes('.bdef') || low.endsWith('.asbdef'))) {
      out.push({
        name: m[1],
        kind: 'determination',
        line: lineNo,
        column: line.indexOf(m[1]) + 1,
        containerName: currentContainer,
      });
      continue;
    }
    m = line.match(/^\s*validation\s+([a-zA-Z0-9_]+)/i);
    if (m && (low.includes('.bdef') || low.endsWith('.asbdef'))) {
      out.push({
        name: m[1],
        kind: 'validation',
        line: lineNo,
        column: line.indexOf(m[1]) + 1,
        containerName: currentContainer,
      });
      continue;
    }
    m = line.match(/^\s*event\s+([a-zA-Z0-9_]+)/i);
    if (m && (low.includes('.bdef') || low.endsWith('.asbdef'))) {
      out.push({
        name: m[1],
        kind: 'event',
        line: lineNo,
        column: line.indexOf(m[1]) + 1,
        containerName: currentContainer,
      });
      continue;
    }
    m = line.match(/^\s*define\s+service\s+([a-zA-Z0-9_/]+)/i);
    if (m) {
      currentContainer = m[1];
      out.push({ name: m[1], kind: 'service', line: lineNo, column: 1, detail: 'SRVD' });
      continue;
    }
    m = line.match(/^\s*define\s+role\s+([a-zA-Z0-9_/]+)/i);
    if (m) {
      currentContainer = m[1];
      out.push({ name: m[1], kind: 'role', line: lineNo, column: 1, detail: 'DCL Role' });
      continue;
    }
    m = line.match(/^\s*annotate\s+(?:view|entity)\s+([a-zA-Z0-9_/]+)/i);
    if (m) {
      currentContainer = m[1];
      out.push({ name: m[1], kind: 'view', line: lineNo, column: 1, detail: 'DDLX' });
      continue;
    }
  }

  return out;
}

// ─── 4. Workspace-Wide Find & Replace ────────────────────────────────────────

export interface WorkspaceSearchMatch {
  file: string;
  line: number;
  column: number;
  matchText: string;
  lineText: string;
  from: number;
  to: number;
  indexInFile: number;
}

export interface FileSearchGroup {
  file: string;
  matches: WorkspaceSearchMatch[];
}

function buildSearchRegex(
  query: string,
  opts: { regex?: boolean; caseSensitive?: boolean }
): RegExp | null {
  if (!query) return null;
  const flags = opts.caseSensitive ? 'g' : 'gi';
  try {
    const pattern = opts.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(pattern, flags);
  } catch {
    return null;
  }
}

export function searchWorkspaceFiles(
  files: SourceFile[],
  query: string,
  opts: { regex?: boolean; caseSensitive?: boolean } = {}
): { groups: FileSearchGroup[]; totalMatches: number; regexError?: string } {
  if (!query) return { groups: [], totalMatches: 0 };
  const re = buildSearchRegex(query, opts);
  if (!re) {
    return { groups: [], totalMatches: 0, regexError: 'Invalid regular expression' };
  }

  const groups: FileSearchGroup[] = [];
  let totalMatches = 0;

  for (const f of files) {
    const matches: WorkspaceSearchMatch[] = [];
    // Compute line start offsets for O(log n) / linear mapping
    const lineStarts: number[] = [0];
    for (let i = 0; i < f.content.length; i++) {
      if (f.content.charCodeAt(i) === 10) lineStarts.push(i + 1);
    }
    const lines = f.content.split(/\r?\n/);

    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    let idx = 0;
    let lineCursor = 0;
    while ((m = re.exec(f.content)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      const from = m.index;
      const to = from + m[0].length;
      while (lineCursor + 1 < lineStarts.length && lineStarts[lineCursor + 1] <= from) {
        lineCursor++;
      }
      matches.push({
        file: f.name,
        line: lineCursor + 1,
        column: from - lineStarts[lineCursor] + 1,
        matchText: m[0],
        lineText: lines[lineCursor] ?? '',
        from,
        to,
        indexInFile: idx++,
      });
      if (matches.length >= 500) break;
    }

    if (matches.length > 0) {
      groups.push({ file: f.name, matches });
      totalMatches += matches.length;
    }
  }

  return { groups, totalMatches };
}

export function replaceInWorkspaceFile(
  content: string,
  query: string,
  replacement: string,
  opts: { regex?: boolean; caseSensitive?: boolean; onlyIndex?: number } = {}
): { content: string; count: number } {
  const re = buildSearchRegex(query, opts);
  if (!re) return { content, count: 0 };

  let count = 0;
  let seen = 0;
  const next = content.replace(re, (...args) => {
    const full = args[0] as string;
    const curIdx = seen++;
    if (opts.onlyIndex !== undefined && curIdx !== opts.onlyIndex) {
      return full;
    }
    count++;
    if (!opts.regex) return replacement;
    // Support $1, $2 capture groups in regex replacement
    return replacement.replace(/\$(\d+|\$)/g, (_tok, grp: string) => {
      if (grp === '$') return '$';
      const n = Number(grp);
      return typeof args[n] === 'string' ? args[n] : '';
    });
  });

  return { content: next, count };
}

// ─── 5. Debugger Watch Expressions & Conditional Breakpoint Evaluator ────────

export interface WatchResolution {
  found: boolean;
  value: string;
  typeLabel?: string;
  raw?: DebugValueView;
}

export function resolveDebugPath(
  variables: Array<[string, DebugValueView]>,
  sy: SyState,
  rawExpr: string
): WatchResolution {
  const expr = rawExpr.trim();
  if (!expr) return { found: false, value: '' };

  // Handle `sy-<field>` system fields
  const syMatch = expr.match(/^sy-([a-zA-Z_]+)$/i);
  if (syMatch) {
    const field = syMatch[1].toLowerCase() as keyof SyState;
    if (field in sy) {
      const val = sy[field];
      return { found: true, value: String(val), typeLabel: typeof val === 'number' ? 'I' : 'C' };
    }
    return { found: false, value: '<unknown sy field>' };
  }

  // Split path like `ls_row-price`, `lt_flights[1]-carrid`, `lo_obj->mv_val`
  const segments = expr
    .replace(/->/g, '-')
    .split('-')
    .map((s) => s.trim())
    .filter(Boolean);

  if (segments.length === 0) return { found: false, value: '' };

  const parseSegment = (seg: string): { name: string; index?: number } => {
    const m = seg.match(/^([^\[]+)\[\s*(\d+)\s*\]$/);
    if (m) return { name: m[1].trim(), index: Number(m[2]) };
    return { name: seg };
  };

  const first = parseSegment(segments[0]);
  const rootEntry = variables.find(
    ([vn]) => vn.toUpperCase() === first.name.toUpperCase()
  );
  if (!rootEntry) {
    return { found: false, value: '<not in scope>' };
  }

  let current: DebugValueView = rootEntry[1];

  const applyTableIndex = (view: DebugValueView, idx1?: number): DebugValueView | null => {
    if (idx1 === undefined) return view;
    if (view.kind !== 'table') return null;
    const row = view.rows[idx1 - 1];
    if (!row) return null;
    const fields: Array<[string, DebugValueView]> = view.columns.map((col, ci) => [
      col,
      { kind: 'scalar', typeLabel: 'FIELD', value: row[ci] ?? '' },
    ]);
    return { kind: 'struct', typeLabel: `${view.typeLabel}[${idx1}]`, fields };
  };

  if (first.index !== undefined) {
    const indexed = applyTableIndex(current, first.index);
    if (!indexed) return { found: false, value: `<index ${first.index} out of bounds>` };
    current = indexed;
  }

  for (let i = 1; i < segments.length; i++) {
    const seg = parseSegment(segments[i]);
    if (current.kind === 'struct') {
      const f = current.fields.find(([fn]) => fn.toUpperCase() === seg.name.toUpperCase());
      if (!f) return { found: false, value: `<field ${seg.name} not found>` };
      current = f[1];
    } else if (current.kind === 'objRef') {
      const a = current.attrs.find(([an]) => an.toUpperCase() === seg.name.toUpperCase());
      if (!a) return { found: false, value: `<attr ${seg.name} not found>` };
      current = a[1];
    } else {
      return { found: false, value: `<cannot access -${seg.name}>` };
    }
    if (seg.index !== undefined) {
      const indexed = applyTableIndex(current, seg.index);
      if (!indexed) return { found: false, value: `<index ${seg.index} out of bounds>` };
      current = indexed;
    }
  }

  if (current.kind === 'scalar') {
    return { found: true, value: current.value, typeLabel: current.typeLabel, raw: current };
  }
  if (current.kind === 'table') {
    return {
      found: true,
      value: `[${current.rowCount} rows]`,
      typeLabel: current.typeLabel,
      raw: current,
    };
  }
  if (current.kind === 'struct') {
    const preview = current.fields
      .slice(0, 4)
      .map(([k, v]) => `${k}=${v.kind === 'scalar' ? v.value : v.typeLabel}`)
      .join(', ');
    return { found: true, value: `{ ${preview} }`, typeLabel: current.typeLabel, raw: current };
  }
  return {
    found: true,
    value: current.objectId ? `<obj#${current.objectId}>` : '<initial ref>',
    typeLabel: current.typeLabel,
    raw: current,
  };
}

function evalAtomCondition(
  variables: Array<[string, DebugValueView]>,
  sy: SyState,
  raw: string
): boolean {
  const s = raw.trim();
  if (!s) return true;

  // Negation: NOT <expr> or !<expr>
  if (/^NOT\s+/i.test(s)) {
    return !evalAtomCondition(variables, sy, s.slice(4));
  }
  if (s.startsWith('!') && !s.startsWith('!=')) {
    return !evalAtomCondition(variables, sy, s.slice(1));
  }

  // `expr IS NOT INITIAL` / `expr IS INITIAL`
  const initMatch = s.match(/^(.+?)\s+IS\s+(NOT\s+)?INITIAL$/i);
  if (initMatch) {
    const resolved = resolveDebugPath(variables, sy, initMatch[1]);
    const isInit =
      !resolved.found ||
      resolved.value.trim() === '' ||
      resolved.value === '0' ||
      resolved.value === '0.00' ||
      resolved.value === '[0 rows]' ||
      resolved.value === '<initial ref>';
    return initMatch[2] ? !isInit : isInit;
  }

  // Binary comparison: `lhs OP rhs`
  const cmpMatch = s.match(/^(.+?)\s*(===|!==|==|!=|<>|<=|>=|<|>|=)\s*(.+)$/);
  if (cmpMatch) {
    const lhsRaw = cmpMatch[1].trim();
    const op = cmpMatch[2];
    const rhsRaw = cmpMatch[3].trim();

    const evalOperand = (tok: string): { str: string; num: number | null; isLit: boolean } => {
      if (
        (tok.startsWith("'") && tok.endsWith("'")) ||
        (tok.startsWith('"') && tok.endsWith('"')) ||
        (tok.startsWith('`') && tok.endsWith('`'))
      ) {
        const inner = tok.slice(1, -1);
        return { str: inner, num: null, isLit: true };
      }
      if (/^-?\d+(?:\.\d+)?$/.test(tok)) {
        return { str: tok, num: Number(tok), isLit: true };
      }
      const r = resolveDebugPath(variables, sy, tok);
      if (!r.found) return { str: '', num: null, isLit: false };
      const trimmedVal = r.value.trim();
      const maybeNum = /^-?\d+(?:\.\d+)?$/.test(trimmedVal) ? Number(trimmedVal) : null;
      return { str: trimmedVal, num: maybeNum, isLit: false };
    };

    const L = evalOperand(lhsRaw);
    const R = evalOperand(rhsRaw);
    const bothNumeric = L.num !== null && R.num !== null;

    switch (op) {
      case '=':
      case '==':
      case '===':
        return bothNumeric ? L.num === R.num : L.str === R.str;
      case '!=':
      case '!==':
      case '<>':
        return bothNumeric ? L.num !== R.num : L.str !== R.str;
      case '<':
        return bothNumeric ? L.num! < R.num! : L.str < R.str;
      case '<=':
        return bothNumeric ? L.num! <= R.num! : L.str <= R.str;
      case '>':
        return bothNumeric ? L.num! > R.num! : L.str > R.str;
      case '>=':
        return bothNumeric ? L.num! >= R.num! : L.str >= R.str;
    }
  }

  // Truthiness of a single variable/expression
  const resolved = resolveDebugPath(variables, sy, s);
  if (!resolved.found) return false;
  const v = resolved.value.trim().toLowerCase();
  return v !== '' && v !== '0' && v !== 'false' && v !== '<initial ref>' && v !== '[0 rows]';
}

/**
 * Evaluates a safe ABAP/JS-style conditional breakpoint expression against a debugger snapshot's
 * locals and `sy` fields (e.g. `lv_i > 3`, `ls_row-currency_code = 'EUR' AND sy-index >= 2`).
 */
export function evaluateDebugCondition(
  variables: Array<[string, DebugValueView]>,
  sy: SyState,
  condition: string
): boolean {
  const trimmed = condition.trim();
  if (!trimmed) return true;

  // Split by OR / || (outside quotes)
  const orParts = splitLogicalOutsideQuotes(trimmed, /\s+OR\s+|\s*\|\|\s*/i);
  return orParts.some((orPart) => {
    const andParts = splitLogicalOutsideQuotes(orPart, /\s+AND\s+|\s*&&\s*/i);
    return andParts.every((atom) => evalAtomCondition(variables, sy, atom));
  });
}

function splitLogicalOutsideQuotes(input: string, sepRe: RegExp): string[] {
  // Simple quote-aware splitter
  const parts: string[] = [];
  let buf = '';
  let quote: string | null = null;
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (quote) {
      buf += ch;
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      buf += ch;
      i++;
      continue;
    }
    const rest = input.slice(i);
    const m = rest.match(new RegExp(`^(?:${sepRe.source})`, 'i'));
    if (m && m[0].length > 0) {
      parts.push(buf.trim());
      buf = '';
      i += m[0].length;
      continue;
    }
    buf += ch;
    i++;
  }
  if (buf.trim()) parts.push(buf.trim());
  return parts;
}

// ─── 6. OData V4 Helpers ($search, sap-messages, ETag, CSDL $metadata) ───────

export function buildODataSearchQuery(rawSearch: string): string | null {
  const trimmed = rawSearch.trim();
  if (!trimmed) return null;
  // Preserve explicit OData boolean operators or quoted phrases; quote bare multi-word phrases
  if (
    trimmed.includes('"') ||
    /\b(AND|OR|NOT)\b/.test(trimmed) ||
    trimmed.includes('(') ||
    !/\s/.test(trimmed)
  ) {
    return trimmed;
  }
  return `"${trimmed.replace(/"/g, '\\"')}"`;
}

export function parseSapMessagesHeader(
  headers?: Record<string, string> | null
): SapMessageItem[] {
  if (!headers) return [];
  const rawEntry = Object.entries(headers).find(([k]) => k.toLowerCase() === 'sap-messages');
  if (!rawEntry || !rawEntry[1]?.trim()) return [];
  try {
    const parsed = JSON.parse(rawEntry[1]) as unknown;
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const out: SapMessageItem[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const msg = typeof obj.message === 'string' ? obj.message : String(obj.text ?? '');
      if (!msg) continue;
      const rawSev = Number(obj.numericSeverity ?? 2);
      const sev: 1 | 2 | 3 | 4 =
        rawSev === 1 ? 1 : rawSev === 3 ? 3 : rawSev === 4 ? 4 : 2;
      out.push({
        code: typeof obj.code === 'string' ? obj.code : undefined,
        message: msg,
        target: typeof obj.target === 'string' ? obj.target : undefined,
        numericSeverity: sev,
        transition: typeof obj.transition === 'boolean' ? obj.transition : undefined,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function extractODataEtag(
  row?: Record<string, unknown> | null,
  headers?: Record<string, string> | null
): string | null {
  if (row && typeof row['@odata.etag'] === 'string' && row['@odata.etag'].trim()) {
    return row['@odata.etag'].trim();
  }
  if (headers) {
    const found = Object.entries(headers).find(([k]) => k.toLowerCase() === 'etag');
    if (found && found[1]?.trim()) return found[1].trim();
  }
  return null;
}

export interface CsdlProperty {
  name: string;
  type: string;
  nullable: boolean;
  isKey: boolean;
}

export interface CsdlNavigationProperty {
  name: string;
  type: string;
  isCollection: boolean;
  targetType: string;
}

export interface CsdlEntityType {
  name: string;
  keys: string[];
  properties: CsdlProperty[];
  navigationProperties: CsdlNavigationProperty[];
}

export interface CsdlOperationParam {
  name: string;
  type: string;
}

export interface CsdlOperation {
  kind: 'action' | 'function';
  name: string;
  isBound: boolean;
  isCollectionBound: boolean;
  bindingEntityType?: string;
  parameters: CsdlOperationParam[];
  returnType?: string;
}

export interface CsdlEntitySet {
  name: string;
  entityType: string;
}

export interface ParsedCsdlMetadata {
  namespace: string;
  entitySets: CsdlEntitySet[];
  entityTypes: CsdlEntityType[];
  actions: CsdlOperation[];
  functions: CsdlOperation[];
}

function parseXmlAttrs(attrStr: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1]] = m[2];
  }
  return attrs;
}

function stripNamespaceAndCollection(rawType: string): { isCollection: boolean; shortType: string } {
  const colMatch = rawType.match(/^Collection\((.+)\)$/);
  const inner = colMatch ? colMatch[1] : rawType;
  const dotIdx = inner.lastIndexOf('.');
  return {
    isCollection: Boolean(colMatch),
    shortType: dotIdx >= 0 ? inner.slice(dotIdx + 1) : inner,
  };
}

/**
 * Dependency-free CSDL 4.0 `$metadata` XML parser extracting Namespace, EntitySets,
 * EntityTypes (Keys, Properties, NavigationProperties), Actions, and Functions.
 */
export function parseCsdlMetadata(xml: string): ParsedCsdlMetadata {
  const nsMatch = xml.match(/<Schema\b([^>]*)>/);
  const namespace = nsMatch ? parseXmlAttrs(nsMatch[1]).Namespace || '' : '';

  const entitySets: CsdlEntitySet[] = [];
  const esRe = /<EntitySet\b([^>]*)\/?\s*>/g;
  let m: RegExpExecArray | null;
  while ((m = esRe.exec(xml)) !== null) {
    const a = parseXmlAttrs(m[1]);
    if (a.Name) {
      entitySets.push({
        name: a.Name,
        entityType: stripNamespaceAndCollection(a.EntityType || '').shortType,
      });
    }
  }

  const entityTypes: CsdlEntityType[] = [];
  const etRe = /<EntityType\b([^>]*)>([\s\S]*?)<\/EntityType>/g;
  while ((m = etRe.exec(xml)) !== null) {
    const attrs = parseXmlAttrs(m[1]);
    const body = m[2];
    const keys: string[] = [];
    const keyRe = /<PropertyRef\b([^>]*)\/?\s*>/g;
    let km: RegExpExecArray | null;
    while ((km = keyRe.exec(body)) !== null) {
      const ka = parseXmlAttrs(km[1]);
      if (ka.Name) keys.push(ka.Name);
    }

    const properties: CsdlProperty[] = [];
    const propRe = /<Property\b([^>]*)\/?\s*>/g;
    let pm: RegExpExecArray | null;
    while ((pm = propRe.exec(body)) !== null) {
      const pa = parseXmlAttrs(pm[1]);
      if (pa.Name) {
        properties.push({
          name: pa.Name,
          type: pa.Type || 'Edm.String',
          nullable: pa.Nullable !== 'false',
          isKey: keys.includes(pa.Name),
        });
      }
    }

    const navigationProperties: CsdlNavigationProperty[] = [];
    const navRe = /<NavigationProperty\b([^>]*)\/?\s*>/g;
    let nm: RegExpExecArray | null;
    while ((nm = navRe.exec(body)) !== null) {
      const na = parseXmlAttrs(nm[1]);
      if (na.Name) {
        const parsedTy = stripNamespaceAndCollection(na.Type || '');
        navigationProperties.push({
          name: na.Name,
          type: na.Type || '',
          isCollection: parsedTy.isCollection,
          targetType: parsedTy.shortType,
        });
      }
    }

    entityTypes.push({
      name: attrs.Name || '',
      keys,
      properties,
      navigationProperties,
    });
  }

  const parseOps = (tag: 'Action' | 'Function'): CsdlOperation[] => {
    const ops: CsdlOperation[] = [];
    const opRe = new RegExp(`<${tag}\\b([^>]*)>([\\s\\S]*?)<\\/${tag}>`, 'g');
    let om: RegExpExecArray | null;
    while ((om = opRe.exec(xml)) !== null) {
      const oa = parseXmlAttrs(om[1]);
      const ob = om[2];
      const isBound = oa.IsBound === 'true';
      const allParams: CsdlOperationParam[] = [];
      const paramRe = /<Parameter\b([^>]*)\/?\s*>/g;
      let prm: RegExpExecArray | null;
      while ((prm = paramRe.exec(ob)) !== null) {
        const pa = parseXmlAttrs(prm[1]);
        if (pa.Name) allParams.push({ name: pa.Name, type: pa.Type || 'Edm.String' });
      }
      let isCollectionBound = false;
      let bindingEntityType: string | undefined;
      let params = allParams;
      if (isBound && allParams.length > 0) {
        const bindInfo = stripNamespaceAndCollection(allParams[0].type);
        isCollectionBound = bindInfo.isCollection;
        bindingEntityType = bindInfo.shortType;
        params = allParams.slice(1);
      }
      const retMatch = ob.match(/<ReturnType\b([^>]*)\/?\s*>/);
      const returnType = retMatch ? parseXmlAttrs(retMatch[1]).Type : undefined;
      ops.push({
        kind: tag === 'Action' ? 'action' : 'function',
        name: oa.Name || '',
        isBound,
        isCollectionBound,
        bindingEntityType,
        parameters: params,
        returnType,
      });
    }
    return ops;
  };

  return {
    namespace,
    entitySets,
    entityTypes,
    actions: parseOps('Action'),
    functions: parseOps('Function'),
  };
}
