// scripts/parsers/directives/tut-playground.ts
//
// Interactive ABAP Cloud & CDS WebAssembly Playground container directive (`:::playground`).
// Extracts one or more fenced ABAP / CDS / BDEF code blocks from the container body
// and renders a lazy-WASM `tut-playground` shortcode with multi-tab editing, `F9` Run,
// `F8` Data Preview, `Shift+F1` Pretty Printer, and "Open in Full ABAP Playground" deep link.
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

import { registerDirective, getRegistry } from '../directive-registry.js';
import type { DirectiveNode } from '../directives.js';

export interface PlaygroundFileEntry {
  name: string;
  lang: string;
  content: string;
}

export function extractPlaygroundFiles(body: string): PlaygroundFileEntry[] {
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  const files: PlaygroundFileEntry[] = [];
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
      if (rawLang === 'cds' || rawLang === 'ddls' || rawLang === 'asddls') {
        name = idx === 1 ? 'zi_view.ddls.asddls' : `zi_view_${idx}.ddls.asddls`;
      } else if (rawLang === 'bdef' || rawLang === 'asbdef') {
        name = idx === 1 ? 'zi_view.bdef.asbdef' : `zi_view_${idx}.bdef.asbdef`;
      } else {
        name = idx === 1 ? 'demo.abap' : `part_${idx}.abap`;
      }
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

export function registerPlaygroundDirective(): void {
  if (getRegistry().has('playground')) return;
  registerDirective({
    name: 'playground',
    kinds: ['container'],
    summary:
      'Interactive zero-backend ABAP Cloud, ABAP SQL, CDS View Entity, and RAP WebAssembly playground.',
    attrs: {
      title: { type: 'string', required: false },
      entity: { type: 'string', required: false },
      unit: { type: 'boolean', required: false, default: false },
    },
    since: '1.50.0',
    render(node: unknown) {
      const n = node as DirectiveNode;
      const files = extractPlaygroundFiles(n.body ?? '');
      const params: Record<string, string> = {
        files: JSON.stringify(files),
      };
      if (typeof n.attrs?.title === 'string' && n.attrs.title.trim()) {
        params.title = n.attrs.title.trim();
      }
      if (typeof n.attrs?.entity === 'string' && n.attrs.entity.trim()) {
        params.entity = n.attrs.entity.trim();
      }
      if (n.attrs?.unit === true || n.attrs?.unit === 'true') {
        params.unit = 'true';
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
