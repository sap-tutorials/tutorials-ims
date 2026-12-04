import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
const require = createRequire(import.meta.url);
const { registry, propose } = require('../../scripts/product-naming/policy.cjs');
const { AUDIT_MAP } = require('../../scripts/product-naming/fields.cjs');
const { collectCandidates, materialize, validateMap } = require('../../scripts/product-naming/export.cjs');
const { auditCandidates } = require('../../scripts/product-naming/audit.cjs');
const snapshot = require('../../docs/public/downloads/product-naming/product-naming-source-2026-12-03.json');

describe('approved product naming policy', () => {
  it('keeps all 27 approved mappings and their first-mention forms faithful to the source', () => {
    expect(registry.sourceSha256).toBe(snapshot.sourceSha256);
    expect(registry.entries).toHaveLength(27);
    for (const entry of registry.entries) {
      const original = snapshot.records.find(r => r.id === entry.id);
      expect(entry.oldName).toBe(original.oldName);
      expect(entry.newName).toBe(original.newName);
      expect(entry.firstMention).toBe(original.firstMention);
    }
  });
  it.each(registry.entries)('renames $id labels exactly and proposes prose for review', entry => {
    const result = propose(entry.oldName);
    expect(result.action).toBe('REPLACE');
    expect(result.matches.map(m => m.id)).toEqual([entry.id]);
    expect(result.newValue).toBe(entry.newName);
    expect(propose(result.newValue)).toBeNull();
    const prose = propose(entry.oldName, { context: 'body' });
    expect(prose.action).toBe('NEEDS_REVIEW');
    expect(prose.newValue).toBeNull();
    expect(prose.proposedValue).toBe(entry.firstMention);
  });
  it('recognizes casing and typographic apostrophes without dropping the apostrophe', () => {
    expect(propose('SAP BTP Developer’s Guide').newValue).toBe("SAP Business AI Platform Developer's Guide");
    expect(propose('SAP Btp, Kyma Runtime').newValue).toBe('Kyma runtime on SAP platform');
    expect(propose('SAP BTP Developer&#39;s Guide').action).toBe('REPLACE');
  });
  it('distinguishes PostgreSQL and Redis options and both Kyma editions', () => {
    expect(propose('PostgreSQL on SAP BTP, hyperscaler option').newValue).toBe('PostgreSQL on SAP platform, hyperscaler option');
    expect(propose('Redis on SAP BTP, hyperscaler option').newValue).toBe('Redis service on SAP platform, hyperscaler option');
    expect(propose('SAP BTP, Kyma runtime, private cloud edition').newValue).toBe('Kyma runtime on SAP platform, private cloud edition');
    expect(propose('SAP BTP, Kyma runtime, dedicated edition').action).toBe('NEEDS_REVIEW');
  });
  it('does not guess the combined runtime/environment category', () => {
    const result = propose('SAP BTP, Cloud Foundry runtime and environment');
    expect(result.action).toBe('NEEDS_REVIEW');
    expect(result.newValue).toBeNull();
  });
  it('does not turn unrelated products or general BTP wording into approved mappings', () => {
    expect(propose('SAP HANA Cloud, SAP AI Core, SAP Build')).toBeNull();
    expect(propose('SAP BTP cockpit and btp CLI').action).toBe('NEEDS_REVIEW');
    expect(propose('Redis on SAP BTPX')).toBeNull();
    expect(propose('OAuth 2x0 on SAP BTP').action).toBe('NEEDS_REVIEW');
  });
  it('preserves code and link destinations while renaming visible link text', () => {
    const name = 'SAP BTP, Kyma runtime';
    expect(propose('`' + name + '`').action).toBe('KEEP');
    const text = '[' + name + '](https://example.com/old-path) and `' + name + '`';
    expect(propose(text).newValue).toBe('[Kyma runtime on SAP platform](https://example.com/old-path) and `' + name + '`');
    expect(propose('```text\n' + name + '\n```').action).toBe('KEEP');
  });
  it('requires review for externally controlled content and retained search aliases', () => {
    const name = "SAP BTP Developer's Guide";
    expect(propose(name, { ownership: 'external' }).action).toBe('NEEDS_REVIEW');
    expect(propose(name, { ownership: 'alias' }).action).toBe('NEEDS_REVIEW');
  });
  it('flags column overflow rather than truncating an approved name', () => {
    const result = propose('Redis on SAP BTP', { maxLength: 20 });
    expect(result.action).toBe('NEEDS_REVIEW');
    expect(result.proposedValue).toBe('Redis service on SAP platform');
  });
  it('offers a reviewed expansion of existing BAIP wording without introducing a blanket BTP mapping', () => {
    const result = propose('Build on SAP BAIP and use the BTP cockpit.', { ownership: 'owned' });
    expect(result.action).toBe('NEEDS_REVIEW');
    expect(result.newValue).toBeNull();
    expect(result.proposedValue).toBe('Build on SAP Business AI Platform and use the BTP cockpit.');
    expect(result.matches).toEqual([]);
    expect(propose('`SAP BAIP`', { ownership: 'owned' }).proposedValue).toBeNull();
  });
  it('never treats cached data as an executable current-record replacement', () => {
    const [record] = auditCandidates([{ source: 'build-cache', entity: 'com.sap.developers.ims.HomepageShelves',
      key: 'cached-id', field: 'title', value: 'Redis on SAP BTP', context: 'label', ownership: 'owned' }]);
    expect(record.action).toBe('NEEDS_REVIEW');
    expect(record.newValue).toBeNull();
    expect(record.proposedValue).toBe('Redis service on SAP platform');
  });
});

describe('database display-text inventory', () => {
  const model = { definitions: Object.fromEntries(AUDIT_MAP.map(meta => [meta.entity, { elements: {
    ID: { key: true, type: 'cds.UUID' },
    ...Object.fromEntries(meta.textFields.map(field => [field, { type: 'cds.String', length: 5000 }])),
  } }])) };
  it('uses current ID keys and excludes stable identifiers, destinations, hashes and tutorials', () => {
    expect(AUDIT_MAP).toHaveLength(24);
    for (const meta of AUDIT_MAP) {
      expect(meta.keyField).toBe('ID');
      expect(meta.entity.endsWith('.Tutorials')).toBe(false);
      expect(meta.textFields).not.toEqual(expect.arrayContaining(['slug']));
      expect(meta.textFields.some(f => ['url', 'titlePath', 'nameLower', 'contentHash', 'aliasLower'].includes(f))).toBe(false);
    }
  });
  it('fails visibly on a missing contract instead of silently skipping an entity', () => {
    expect(() => validateMap({ definitions: {} })).toThrow('Missing entity/key');
  });
  it('records zero-match coverage and reads large text separately without requiring a database', async () => {
    const largeModel = structuredClone(model);
    const entity = AUDIT_MAP[0].entity;
    largeModel.definitions[entity].elements.description = { type: 'cds.LargeString' };
    const reads = [];
    const result = await collectCandidates(largeModel, async (meta, columns) => {
      reads.push({ entity: meta.entity, columns });
      return meta.entity === entity ? [{ ID: 'shelf-1', title: 'No rename here' }] : [];
    }, async () => Readable.from([Buffer.from('Read about SAP BTP, Kyma runtime.')]));
    expect(reads[0].columns).not.toContain('description');
    expect(result.candidates).toEqual([expect.objectContaining({ key: 'shelf-1', field: 'description',
      value: 'Read about SAP BTP, Kyma runtime.', context: 'body' })]);
    expect(result.coverage).toHaveLength(24);
    expect(result.coverage[1].matchedFields).toBe(0);
  });
  it('consumes UTF-8 LOB chunks and rejects unsupported values', async () => {
    const bytes = Buffer.from('Developer’s Guide');
    expect(await materialize(Readable.from([bytes.subarray(0, 10), bytes.subarray(10)]))).toBe('Developer’s Guide');
    await expect(materialize({ unexpected: true })).rejects.toThrow('Unsupported');
  });
});
