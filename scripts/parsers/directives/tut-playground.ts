// scripts/parsers/directives/tut-playground.ts
//
// Interactive multi-runtime WebAssembly Playground container directive (`:::playground`).
// Supports ABAP Cloud & CDS (`abap`), SAP CAP (`cap`), Python for SAP Business AI Platform
// (`python`), SAP Business AI Platform Simulator (`platform`), and end-to-end Platform Mesh
// (`mesh`) — all running 100% client-side in pure-Rust WebAssembly with zero backend.
//
// Backward-compatible: omitting `runtime` auto-detects from fenced code blocks and defaults
// to `'abap'` for every existing ABAP Cloud / DDLS / BDEF tutorial.
//
// Authoring syntax:
//   :::playground{title="Top EUR Flights" entity="/DMO/FLIGHT"}
//   ```abap [zcl_demo.abap]
//   SELECT FROM /dmo/flight
//     FIELDS carrier_id, connection_id, price
//     WHERE currency_code = 'EUR'
//     ORDER BY price DESCENDING
//     INTO TABLE @FINAL(lt_top)
//     UP TO 3 ROWS.
//   out->write( lt_top ).
//   ```
//   :::
//
//   :::playground{runtime="cap" title="Bookshop OData V4" request="GET /odata/v4/catalog/Books?$top=3" persona="admin"}
//   ```cds [db/schema.cds]
//   namespace my.bookshop;
//   entity Books { key ID : Integer; title : String; stock : Integer; }
//   ```
//   :::

import { registerDirective, getRegistry } from '../directive-registry.js';
import type { DirectiveNode } from '../directives.js';

export type PlaygroundRuntime = 'abap' | 'cap' | 'python' | 'platform' | 'mesh';

export const PLAYGROUND_RUNTIMES: readonly PlaygroundRuntime[] = [
  'abap',
  'cap',
  'python',
  'platform',
  'mesh',
] as const;

const VALID_RUNTIMES = new Set<string>(PLAYGROUND_RUNTIMES);

export type PlaygroundMode = 'standard' | 'notebook' | 'terminal' | 'repl';

export const PLAYGROUND_MODES: readonly PlaygroundMode[] = [
  'standard',
  'notebook',
  'terminal',
  'repl',
] as const;

const VALID_MODES = new Set<string>(PLAYGROUND_MODES);

const PERCENT_CELL_RE = /^[ \t]*# %%(?:[ \t]|$)/gm;

export interface PlaygroundFileEntry {
  name: string;
  lang: string;
  content: string;
}

const ABAP_CDS_RE =
  /(?:^|\n)\s*(?:@AbapCatalog|@AccessControl|define\s+(?:root\s+)?(?:view\s+entity|custom\s+entity|abstract\s+entity|table\s+function|behavior\s+for)\b|annotate\s+view\b|grant\s+select\s+on\b|as\s+select\s+from\s+\/)/i;

const CAP_SERVICE_CDS_RE = /(?:^|\n)\s*service\s+[A-Za-z_][A-Za-z0-9_.]*\s*(?:\(|\{|as\b)/m;

const PLATFORM_CONFIG_BASENAMES = new Set([
  'mta.yaml',
  'mta.yml',
  'xs-app.json',
  'xs-security.json',
  'manifest.yaml',
  'manifest.yml',
  'destinations.json',
]);

function baseNameLower(filePath: string): string {
  const parts = filePath.replace(/\\/g, '/').split('/');
  return (parts[parts.length - 1] || '').toLowerCase();
}

function isAbapCdsContent(content: string): boolean {
  return ABAP_CDS_RE.test(content);
}

function pickUniqueName(preferred: string, fallback: string, usedNames: Set<string>): string {
  if (!usedNames.has(preferred)) {
    usedNames.add(preferred);
    return preferred;
  }
  usedNames.add(fallback);
  return fallback;
}

export function extractPlaygroundFiles(
  body: string,
  explicitRuntime?: PlaygroundRuntime,
): PlaygroundFileEntry[] {
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  const files: PlaygroundFileEntry[] = [];
  const usedNames = new Set<string>();
  let i = 0;

  while (i < lines.length) {
    const openMatch = lines[i].match(/^[ \t]*(`{3,}|~{3,})[ \t]*([^\n]*)$/);
    if (!openMatch) {
      i++;
      continue;
    }
    const marker = openMatch[1];
    const info = openMatch[2].trim();
    const fenceChar = marker[0];
    const closeRe = new RegExp(`^[ \\t]*\\${fenceChar}{${marker.length},}[ \\t]*$`);

    let closeIdx = i + 1;
    while (closeIdx < lines.length && !closeRe.test(lines[closeIdx])) {
      closeIdx++;
    }

    const content = lines.slice(i + 1, closeIdx).join('\n') + '\n';
    const langMatch = info.match(/^([a-zA-Z0-9_+-]+)/);
    const rawLang = (langMatch ? langMatch[1] : 'abap').toLowerCase();
    const bracketMatch = info.match(/\[([^\]]+)\]/);
    const fileAttrMatch = info.match(/(?:file|title|name)=["']?([^"'\s\]]+)["']?/i);

    let name = (bracketMatch?.[1] || fileAttrMatch?.[1] || '').trim();
    if (!name) {
      const idx = files.length + 1;
      if (rawLang === 'ddls' || rawLang === 'asddls') {
        name = pickUniqueName('zi_view.ddls.asddls', `zi_view_${idx}.ddls.asddls`, usedNames);
      } else if (rawLang === 'bdef' || rawLang === 'asbdef') {
        name = pickUniqueName('zi_view.bdef.asbdef', `zi_view_${idx}.bdef.asbdef`, usedNames);
      } else if (rawLang === 'cds') {
        if (explicitRuntime === 'abap' || isAbapCdsContent(content)) {
          name = pickUniqueName('zi_view.ddls.asddls', `zi_view_${idx}.ddls.asddls`, usedNames);
        } else if (CAP_SERVICE_CDS_RE.test(content)) {
          name = pickUniqueName('srv/service.cds', `srv/service_${idx}.cds`, usedNames);
        } else {
          name = pickUniqueName('db/schema.cds', `db/schema_${idx}.cds`, usedNames);
        }
      } else if (rawLang === 'js' || rawLang === 'javascript' || rawLang === 'mjs' || rawLang === 'cjs') {
        name = pickUniqueName('srv/service.js', `srv/service_${idx}.js`, usedNames);
      } else if (rawLang === 'ipynb' || rawLang === 'notebook') {
        name = pickUniqueName('notebook.ipynb', `notebook_${idx}.ipynb`, usedNames);
      } else if (rawLang === 'py' || rawLang === 'python') {
        name = pickUniqueName('main.py', `script_${idx}.py`, usedNames);
      } else if (rawLang === 'md' || rawLang === 'markdown') {
        name = pickUniqueName('notes.md', `notes_${idx}.md`, usedNames);
      } else if (rawLang === 'yaml' || rawLang === 'yml') {
        name = pickUniqueName('mta.yaml', `config_${idx}.yaml`, usedNames);
      } else if (rawLang === 'json') {
        name = pickUniqueName('xs-app.json', `config_${idx}.json`, usedNames);
      } else if (rawLang === 'csv') {
        name = pickUniqueName('db/data/Books.csv', `db/data/data_${idx}.csv`, usedNames);
      } else if (rawLang === 'hdbcalculationview') {
        name = pickUniqueName(
          'db/src/view.hdbcalculationview',
          `db/src/view_${idx}.hdbcalculationview`,
          usedNames,
        );
      } else if (rawLang === 'xml') {
        name = pickUniqueName('artifact.xml', `artifact_${idx}.xml`, usedNames);
      } else if (rawLang === 'hdbprocedure') {
        name = pickUniqueName(
          'db/src/proc.hdbprocedure',
          `db/src/proc_${idx}.hdbprocedure`,
          usedNames,
        );
      } else if (rawLang === 'sql') {
        name = pickUniqueName('query.sql', `query_${idx}.sql`, usedNames);
      } else if (rawLang === 'hdbview') {
        name = pickUniqueName('db/src/view.hdbview', `db/src/view_${idx}.hdbview`, usedNames);
      } else if (rawLang === 'sh' || rawLang === 'bash' || rawLang === 'console' || rawLang === 'shell') {
        name = pickUniqueName('commands.sh', `commands_${idx}.sh`, usedNames);
      } else {
        name = pickUniqueName('demo.abap', `part_${idx}.abap`, usedNames);
      }
    } else {
      usedNames.add(name);
    }

    files.push({ name, lang: rawLang, content });
    i = closeIdx + 1;
  }

  if (files.length === 0 && body.trim().length > 0) {
    files.push({
      name: 'demo.abap',
      lang: 'abap',
      content: body.trim() + '\n',
    });
  }

  return files;
}

export function detectPlaygroundRuntime(
  files: PlaygroundFileEntry[],
  explicitRuntime?: string,
  explicitMode?: PlaygroundMode,
): PlaygroundRuntime {
  const explicit = (explicitRuntime || '').trim().toLowerCase();
  if (VALID_RUNTIMES.has(explicit)) {
    return explicit as PlaygroundRuntime;
  }

  let hasAbap = false;
  let hasCap = false;
  let hasPython = false;
  let hasPlatform = false;

  for (const f of files) {
    const lowName = (f.name || '').toLowerCase();
    const base = baseNameLower(f.name || '');
    const lang = (f.lang || '').toLowerCase();

    if (lang === 'md' || lang === 'markdown' || lowName.endsWith('.md')) {
      continue;
    }

    const isAbapFile =
      lang === 'abap' ||
      lang === 'ddls' ||
      lang === 'asddls' ||
      lang === 'bdef' ||
      lang === 'asbdef' ||
      lang === 'ddlx' ||
      lang === 'dcls' ||
      lang === 'srvd' ||
      lowName.endsWith('.abap') ||
      lowName.endsWith('.asddls') ||
      lowName.endsWith('.ddls') ||
      lowName.endsWith('.asbdef') ||
      lowName.endsWith('.bdef') ||
      lowName.endsWith('.asddlxs') ||
      lowName.endsWith('.asdcls') ||
      lowName.endsWith('.srvdsrv') ||
      (lang === 'cds' && isAbapCdsContent(f.content));

    if (isAbapFile) {
      hasAbap = true;
      continue;
    }

    const isPythonFile =
      lang === 'py' ||
      lang === 'python' ||
      lang === 'ipynb' ||
      lang === 'notebook' ||
      lowName.endsWith('.py') ||
      lowName.endsWith('.ipynb');
    if (isPythonFile) {
      hasPython = true;
      continue;
    }

    const isPlatformFile =
      PLATFORM_CONFIG_BASENAMES.has(base) ||
      lang === 'yaml' ||
      lang === 'yml' ||
      lang === 'sh' ||
      lang === 'bash' ||
      lang === 'console' ||
      lang === 'shell' ||
      lowName.endsWith('.yaml') ||
      lowName.endsWith('.yml') ||
      lowName.endsWith('.sh') ||
      ((lang === 'json' || lowName.endsWith('.json')) && base !== 'package.json');

    if (isPlatformFile) {
      hasPlatform = true;
      continue;
    }

    const isCapFile =
      lang === 'cds' ||
      lang === 'js' ||
      lang === 'javascript' ||
      lang === 'mjs' ||
      lang === 'cjs' ||
      lang === 'ts' ||
      lang === 'typescript' ||
      lang === 'csv' ||
      lang === 'hdbcalculationview' ||
      lang === 'hdbview' ||
      lang === 'hdbprocedure' ||
      lowName.endsWith('.cds') ||
      lowName.endsWith('.js') ||
      lowName.endsWith('.mjs') ||
      lowName.endsWith('.cjs') ||
      lowName.endsWith('.ts') ||
      lowName.endsWith('.csv') ||
      lowName.endsWith('.hdbcalculationview') ||
      lowName.endsWith('.hdbview') ||
      lowName.endsWith('.hdbprocedure') ||
      base === 'package.json';

    if (isCapFile) {
      hasCap = true;
    }
  }

  // Mixed multi-runtime workspaces automatically upgrade to end-to-end Platform Mesh
  if ((hasCap && hasPlatform) || (hasCap && hasPython) || (hasPython && hasPlatform)) {
    return 'mesh';
  }
  if (hasAbap && (hasCap || hasPython || hasPlatform)) {
    return 'mesh';
  }
  if (hasCap) return 'cap';
  if (hasPython) return 'python';
  if (hasPlatform) return 'platform';
  if (explicitMode === 'notebook') return 'python';
  if (explicitMode === 'terminal') return 'platform';
  if (explicitMode === 'repl') return 'cap';
  return 'abap';
}

function hasMultiplePercentCells(content: string): boolean {
  const matches = content.match(PERCENT_CELL_RE);
  if (!matches || matches.length === 0) return false;
  if (matches.length >= 2) return true;
  // Single `# %%` marker with non-empty code preceding it also forms 2 cells
  const firstIdx = content.search(/^[ \t]*# %%(?:[ \t]|$)/m);
  if (firstIdx > 0 && content.slice(0, firstIdx).trim().length > 0) {
    return true;
  }
  return false;
}

export function detectPlaygroundMode(
  files: PlaygroundFileEntry[],
  runtime: PlaygroundRuntime,
  explicitMode?: string,
): PlaygroundMode {
  const explicit = (explicitMode || '').trim().toLowerCase();
  if (VALID_MODES.has(explicit)) {
    return explicit as PlaygroundMode;
  }

  for (const f of files) {
    const lowName = (f.name || '').toLowerCase();
    const lang = (f.lang || '').toLowerCase();
    if (lowName.endsWith('.ipynb') || lang === 'ipynb' || lang === 'notebook') {
      return 'notebook';
    }
  }

  if (runtime === 'python') {
    for (const f of files) {
      const lowName = (f.name || '').toLowerCase();
      const lang = (f.lang || '').toLowerCase();
      if (
        (lowName.endsWith('.py') || lang === 'py' || lang === 'python') &&
        hasMultiplePercentCells(f.content || '')
      ) {
        return 'notebook';
      }
    }
  }

  return 'standard';
}

export function registerPlaygroundDirective(): void {
  if (getRegistry().has('playground')) return;
  registerDirective({
    name: 'playground',
    kinds: ['container'],
    summary:
      'Interactive zero-backend WebAssembly playground for ABAP Cloud, SAP CAP, Python, SAP Business AI Platform Simulator, and Platform Mesh.',
    attrs: {
      title: { type: 'string', required: false },
      entity: { type: 'string', required: false },
      unit: { type: 'boolean', required: false, default: false },
      runtime: {
        type: 'enum',
        values: [...PLAYGROUND_RUNTIMES],
        required: false,
      },
      mode: {
        type: 'enum',
        values: [...PLAYGROUND_MODES],
        required: false,
      },
      request: { type: 'string', required: false },
      command: { type: 'string', required: false },
      persona: { type: 'string', required: false },
    },
    since: '1.50.0',
    render(node: unknown) {
      const n = node as DirectiveNode;
      const rawExplicitRuntime =
        typeof n.attrs?.runtime === 'string' ? n.attrs.runtime.trim().toLowerCase() : undefined;
      const explicitRuntime =
        rawExplicitRuntime && VALID_RUNTIMES.has(rawExplicitRuntime)
          ? (rawExplicitRuntime as PlaygroundRuntime)
          : undefined;
      const rawExplicitMode =
        typeof n.attrs?.mode === 'string' ? n.attrs.mode.trim().toLowerCase() : undefined;
      const explicitMode =
        rawExplicitMode && VALID_MODES.has(rawExplicitMode)
          ? (rawExplicitMode as PlaygroundMode)
          : undefined;
      const files = extractPlaygroundFiles(n.body ?? '', explicitRuntime);
      const runtime = detectPlaygroundRuntime(files, explicitRuntime, explicitMode);
      const mode = detectPlaygroundMode(files, runtime, explicitMode);

      const params: Record<string, string> = {
        files: JSON.stringify(files),
      };
      if (runtime !== 'abap' || explicitRuntime !== undefined) {
        params.runtime = runtime;
      }
      if (mode !== 'standard') {
        params.mode = mode;
      }
      if (typeof n.attrs?.title === 'string' && n.attrs.title.trim()) {
        params.title = n.attrs.title.trim();
      }
      if (typeof n.attrs?.entity === 'string' && n.attrs.entity.trim()) {
        params.entity = n.attrs.entity.trim();
      }
      if (n.attrs?.unit === true || n.attrs?.unit === 'true') {
        params.unit = 'true';
      }
      if (typeof n.attrs?.request === 'string' && n.attrs.request.trim()) {
        params.request = n.attrs.request.trim();
      }
      if (typeof n.attrs?.command === 'string' && n.attrs.command.trim()) {
        params.command = n.attrs.command.trim();
      }
      if (typeof n.attrs?.persona === 'string' && n.attrs.persona.trim()) {
        params.persona = n.attrs.persona.trim();
      }
      return {
        shortcode: 'tut-playground',
        params,
      };
    },
    toText(node: unknown): string {
      const n = node as DirectiveNode;
      const files = extractPlaygroundFiles(n.body ?? '');
      return files.map((f) => f.content).join('\n\n');
    },
  });
}
