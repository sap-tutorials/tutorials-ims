import { describe, expect, it } from 'vitest';
import {
  PERSONAS,
  RUNTIME_META,
  STARTER_TEMPLATES,
  getStarterById,
  getStarterForRuntime,
} from '../data/starters';
import { parseIpynb } from '../lib/ipynb';
import {
  decodeWorkspaceFromHash,
  encodeWorkspaceToHash,
  encodeWorkspaceToShareUrl,
  inferRuntimeFromFiles,
} from '../lib/share-hash';
import { buildProjectZipBytes } from '../lib/zip-export';
import type { RuntimeMode } from '../types/platform';

describe('Share Hash Deep-Link Encoder & Decoder (#ws=z / #ws=u)', () => {
  it('round-trips compressed #ws=z.<deflate-raw-base64url> workspace payload', async () => {
    const starter = getStarterForRuntime('cap');
    const hash = await encodeWorkspaceToHash(starter.files, {
      runtime: 'cap',
      active: 'srv/cat-service.js',
      title: starter.title,
    });
    expect(hash.startsWith('ws=z.') || hash.startsWith('ws=u.')).toBe(true);

    const decoded = await decodeWorkspaceFromHash(`#${hash}`);
    expect(decoded).not.toBeNull();
    expect(decoded?.runtime).toBe('cap');
    expect(decoded?.active).toBe('srv/cat-service.js');
    expect(decoded?.title).toBe(starter.title);
    expect(decoded?.files).toEqual(starter.files);
  });

  it('round-trips #ws=z and #ws=u payloads with mode="notebook", mode="terminal", and mode="repl"', async () => {
    const nbStarter = getStarterById('python-notebook-kg-rag')!;
    const nbHash = await encodeWorkspaceToHash(nbStarter.files, {
      runtime: 'python',
      mode: 'notebook',
      active: nbStarter.defaultFile,
      title: nbStarter.title,
    });
    expect(nbHash.startsWith('ws=z.') || nbHash.startsWith('ws=u.')).toBe(true);
    const nbDecoded = await decodeWorkspaceFromHash(`#${nbHash}`);
    expect(nbDecoded).not.toBeNull();
    expect(nbDecoded?.runtime).toBe('python');
    expect(nbDecoded?.mode).toBe('notebook');
    expect(nbDecoded?.active).toBe('hana_kg_rag.ipynb');
    expect(nbDecoded?.files).toEqual(nbStarter.files);

    const cliStarter = getStarterById('platform-cli-codejam')!;
    const termHash = await encodeWorkspaceToHash(cliStarter.files, {
      runtime: 'platform',
      mode: 'terminal',
      active: cliStarter.defaultFile,
      title: cliStarter.title,
    });
    const termDecoded = await decodeWorkspaceFromHash(`#${termHash}`);
    expect(termDecoded).not.toBeNull();
    expect(termDecoded?.runtime).toBe('platform');
    expect(termDecoded?.mode).toBe('terminal');
    expect(termDecoded?.active).toBe('commands.sh');

    const replHash = await encodeWorkspaceToHash(
      [{ name: 'db/schema.cds', content: 'entity Books { key ID: Integer; }' }],
      {
        runtime: 'cap',
        mode: 'repl',
        forceUncompressed: true,
      }
    );
    expect(replHash.startsWith('ws=u.')).toBe(true);
    const replDecoded = await decodeWorkspaceFromHash(`#${replHash}`);
    expect(replDecoded?.mode).toBe('repl');
    expect(replDecoded?.runtime).toBe('cap');
  });

  it('round-trips uncompressed #ws=u.<base64url> payload and infers runtime when omitted', async () => {
    const pyFiles = [{ name: 'main.py', content: 'print("hello sap ai")\n' }];
    const hash = await encodeWorkspaceToHash(pyFiles, {
      active: 'main.py',
      forceUncompressed: true,
    });
    expect(hash.startsWith('ws=u.')).toBe(true);

    const decoded = await decodeWorkspaceFromHash(hash);
    expect(decoded).not.toBeNull();
    expect(decoded?.runtime).toBe('python');
    expect(decoded?.files).toEqual(pyFiles);
  });

  it('builds full share URLs and rejects malformed hash tokens gracefully', async () => {
    const starter = getStarterForRuntime('mesh');
    const res = await encodeWorkspaceToShareUrl(starter.files, {
      runtime: 'mesh',
      active: starter.defaultFile,
      baseUrl: 'https://developers.sap.com/platform-playground',
    });
    expect(res.fullUrl).toContain('https://developers.sap.com/platform-playground#ws=');
    expect(res.length).toBe(res.fullUrl.length);

    expect(await decodeWorkspaceFromHash('')).toBeNull();
    expect(await decodeWorkspaceFromHash('#ws=z.invalid!!!')).toBeNull();
    expect(await decodeWorkspaceFromHash('#foo=bar')).toBeNull();
  });

  it('infers all 4 runtime modes from file extensions including .ipynb', () => {
    expect(inferRuntimeFromFiles([{ name: 'db/schema.cds', content: '' }])).toBe('cap');
    expect(inferRuntimeFromFiles([{ name: 'main.py', content: '' }])).toBe('python');
    expect(inferRuntimeFromFiles([{ name: 'hana_kg_rag.ipynb', content: '' }])).toBe('python');
    expect(inferRuntimeFromFiles([{ name: 'mta.yaml', content: '' }])).toBe('platform');
    expect(
      inferRuntimeFromFiles([
        { name: 'mta.yaml', content: '' },
        { name: 'db/schema.cds', content: '' },
        { name: 'ai_enrich.py', content: '' },
      ])
    ).toBe('mesh');
  });
});

describe('Pure-TS PKZIP Project Exporter', () => {
  it('generates a valid store-mode PKZIP archive with PK headers, EOCD, and preserved paths', () => {
    const starter = getStarterForRuntime('cap');
    const zip = buildProjectZipBytes(starter.files, {
      title: starter.title,
      runtime: 'cap',
      includeReadme: true,
    });

    expect(zip.byteLength).toBeGreaterThan(100);
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);

    // Local File Header signature: PK\x03\x04 (0x04034b50 little-endian)
    expect(zip[0]).toBe(0x50); // 'P'
    expect(zip[1]).toBe(0x4b); // 'K'
    expect(view.getUint32(0, true)).toBe(0x04034b50);

    // End of Central Directory signature: PK\x05\x06 (0x06054b50 little-endian)
    const eocdOffset = zip.byteLength - 22;
    expect(view.getUint32(eocdOffset, true)).toBe(0x06054b50);

    // Entry count = starter files + generated README.md
    const totalEntries = view.getUint16(eocdOffset + 10, true);
    expect(totalEntries).toBe(starter.files.length + 1);

    // Verify Central Directory header signature at centralStart
    const centralStart = view.getUint32(eocdOffset + 16, true);
    expect(view.getUint32(centralStart, true)).toBe(0x02014b50);

    // Confirm nested paths & README content are stored verbatim in archive
    const rawText = new TextDecoder().decode(zip);
    expect(rawText).toContain('db/schema.cds');
    expect(rawText).toContain('srv/cat-service.js');
    expect(rawText).toContain('README.md');
    expect(rawText).toContain('SAP Business AI Platform Playground');
  });
});

describe('Starter Templates (all 11 starters) & SAP Business AI Platform Naming Integrity', () => {
  const modes: RuntimeMode[] = ['cap', 'python', 'platform', 'mesh'];

  it('provides 11 complete starter templates covering every runtime mode', () => {
    expect(STARTER_TEMPLATES).toHaveLength(11);
    for (const mode of modes) {
      const tpl = getStarterForRuntime(mode);
      expect(tpl.runtime).toBe(mode);
    }
    for (const tpl of STARTER_TEMPLATES) {
      expect(tpl.files.length).toBeGreaterThan(0);
      expect(tpl.files.some((f) => f.name === tpl.defaultFile)).toBe(true);
      for (const f of tpl.files) {
        expect(f.name.trim().length).toBeGreaterThan(0);
        expect(f.content.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it('includes all required files across core and v0.2.0 CodeJam starters', () => {
    const capNames = getStarterForRuntime('cap').files.map((f) => f.name);
    expect(capNames).toEqual(
      expect.arrayContaining(['db/schema.cds', 'db/data/Books.csv', 'srv/cat-service.cds', 'srv/cat-service.js'])
    );

    const pyCode = getStarterForRuntime('python').files[0].content;
    expect(pyCode).toContain('gen_ai_hub.proxy.native.openai');
    expect(pyCode).toContain('COSINE_SIMILARITY');
    expect(pyCode).toContain('SAP_DOCS_VECTORS');
    expect(pyCode).toContain('hana_ml');
    expect(pyCode).toContain('cfenv');

    // 3 Python Notebook starters parse as valid nbformat v4.5 .ipynb documents
    const kgNb = getStarterById('python-notebook-kg-rag')!;
    expect(kgNb.mode).toBe('notebook');
    const kgCells = parseIpynb(kgNb.files[0].content);
    expect(kgCells.length).toBeGreaterThanOrEqual(4);
    const kgSrc = kgCells.map((c) => c.source).join('\n');
    expect(kgSrc).toContain('INSERT DATA');
    expect(kgSrc).toContain('SPARQL_TABLE');
    expect(kgSrc).toContain('COSINE_SIMILARITY');
    expect(kgSrc).toContain('plot_bar');

    const agentNb = getStarterById('python-notebook-agents')!;
    expect(agentNb.mode).toBe('notebook');
    const agentSrc = parseIpynb(agentNb.files[0].content)
      .map((c) => c.source)
      .join('\n');
    expect(agentSrc).toContain('@tool');
    expect(agentSrc).toContain('crew.kickoff()');
    expect(agentSrc).toContain('StateGraph');
    expect(agentSrc).toContain('RPT1Client');
    expect(agentSrc).toContain('AgentCard');

    const mlNb = getStarterById('python-notebook-hana-ml')!;
    expect(mlNb.mode).toBe('notebook');
    const mlSrc = parseIpynb(mlNb.files[0].content)
      .map((c) => c.source)
      .join('\n');
    expect(mlSrc).toContain('UnifiedReport');
    expect(mlSrc).toContain('train_test_split');
    expect(mlSrc).toContain('RDTClassifier');
    expect(mlSrc).toContain('feature_importances');

    // CAP + Fiori Elements Live Preview starter
    const fiori = getStarterById('cap-fiori-bookshop')!;
    expect(fiori.files.map((f) => f.name)).toEqual(
      expect.arrayContaining([
        'db/schema.cds',
        'db/data/Books.csv',
        'srv/cat-service.cds',
        'srv/cat-service.js',
        'webapp/manifest.json',
      ])
    );
    const fioriCds = fiori.files.find((f) => f.name === 'srv/cat-service.cds')!.content;
    expect(fioriCds).toContain('UI.HeaderInfo');
    expect(fioriCds).toContain('UI.LineItem');
    expect(fioriCds).toContain('UI.Facets');
    expect(fioriCds).toContain('UI.SelectionFields');

    // CAP AI Service + cds.test() starter
    const capAi = getStarterById('cap-ai-pii-tests')!;
    expect(capAi.files.map((f) => f.name)).toEqual(
      expect.arrayContaining([
        'db/schema.cds',
        'srv/ai-service.cds',
        'srv/ai-service.js',
        'test/ai-service.test.js',
      ])
    );
    expect(capAi.files.find((f) => f.name === 'db/schema.cds')!.content).toContain('Vector(8)');
    expect(capAi.files.find((f) => f.name === 'srv/ai-service.js')!.content).toContain(
      '@sap-ai-sdk/orchestration'
    );
    expect(capAi.files.find((f) => f.name === 'test/ai-service.test.js')!.content).toContain(
      'cds.test'
    );

    // Interactive CLI starter
    const cli = getStarterById('platform-cli-codejam')!;
    expect(cli.mode).toBe('terminal');
    expect(cli.files.map((f) => f.name)).toEqual(
      expect.arrayContaining([
        'kyma-agent.yaml',
        'mta.yaml',
        'xs-app.json',
        'xs-security.json',
        'commands.sh',
      ])
    );

    // Virtual Mesh Event Grounding & MCP starter
    const meshEv = getStarterById('mesh-event-grounding-mcp')!;
    expect(meshEv.files.map((f) => f.name)).toEqual(
      expect.arrayContaining([
        'xs-app.json',
        'xs-security.json',
        'db/schema.cds',
        'srv/cat-service.cds',
        'srv/cat-service.js',
        'event_grounding.py',
      ])
    );
  });

  it('uses SAP Business AI Platform naming and never uses "BTP" in UI labels, descriptions, or starter files', () => {
    for (const tpl of STARTER_TEMPLATES) {
      expect(tpl.title).not.toMatch(/\bBTP\b/);
      expect(tpl.subtitle).not.toMatch(/\bBTP\b/);
      expect(tpl.description).not.toMatch(/\bBTP\b/);
      for (const f of tpl.files) {
        expect(f.content).not.toMatch(/\bBTP\b/);
      }
    }
    for (const meta of Object.values(RUNTIME_META)) {
      expect(meta.title).not.toMatch(/\bBTP\b/);
      expect(meta.subtitle).not.toMatch(/\bBTP\b/);
    }
    for (const persona of Object.values(PERSONAS)) {
      expect(persona.label).not.toMatch(/\bBTP\b/);
      expect(persona.description).not.toMatch(/\bBTP\b/);
    }
  });
});
