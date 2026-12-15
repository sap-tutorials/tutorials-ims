// test/unit/kg-naming-integration.test.js
//
// Unit tests for SAP Naming Center <-> Knowledge Graph integration (#3480):
//   Phase 1: Deterministic ConceptAliases + NamingTermMappings concept-seed
//            injection in computeKgSignal() and searchKgHandler()
//   Phase 2: Alias & Naming Center canonicalization in loadConceptRegistry() /
//            resolveConceptCandidates() / insertMintedConcept(), plus
//            automated linkConceptsToNaming() in consolidate-concepts-job.js
//   Phase 3: Scoped public-safe Naming Center RDF projection
//            (buildConceptNamingTriples + projectFromFixtures + projectTriples)

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import cds from '@sap/cds';
import {
  extractNamingLookupKeys,
  resolveNamingConceptSeeds,
  mergeConceptSeeds,
} from '../../srv/lib/kg/_search-fetches.js';
import {
  computeKgSignal,
  _resetForTest,
} from '../../srv/lib/search-kg-signal.js';
import { searchKgHandler } from '../../srv/lib/kg/search-kg-handler.js';
import {
  loadConceptRegistry,
  resolveConceptCandidates,
  insertMintedConcept,
} from '../../srv/lib/kg-merge-on-write.js';
import {
  projectFromFixtures,
  projectTriples,
  buildConceptNamingTriples,
  IMS_ALT_LABEL,
  IMS_PART_OF_PORTFOLIO,
  IMS_CANONICAL_CONCEPT,
  PORTFOLIO_UMBRELLA_DENYLIST,
} from '../../srv/lib/kg-projection.js';
import { linkConceptsToNaming } from '../../srv/lib/naming/link-concepts-to-naming.js';
import { runConsolidateConcepts } from '../../srv/jobs/consolidate-concepts-job.js';

const KG = 'https://developers.sap.com/kg/';

function encode(vec) {
  const buf = Buffer.alloc(vec.length * 4);
  for (let i = 0; i < vec.length; i++) buf.writeFloatLE(vec[i], i * 4);
  return buf;
}

function unit(i, dims = 1536) {
  const v = new Array(dims).fill(0);
  v[i] = 1;
  return v;
}

// ---------------------------------------------------------------------------
// Phase 1: Deterministic Naming / Alias Concept Seeds in KG Search
// ---------------------------------------------------------------------------

describe('Phase 1 — Naming Center & ConceptAliases deterministic KG search seeds (#3480)', () => {
  let db;

  beforeAll(async () => {
    cds.env.requires.db = { kind: 'sqlite', credentials: { url: ':memory:' } };
    db = await cds.connect.to('db');
    await cds.deploy(cds.model || 'db/schema.cds').to(db);

    const published = { status: 'ACTIVE', publishedAt: new Date().toISOString(), mergedInto_ID: null };

    await db.run(INSERT.into('com.sap.developers.ims.Concepts').entries([
      {
        ID: 'c-int-suite',
        slug: 'sap-integration-suite',
        name: 'SAP Integration Suite',
        embedding: encode(unit(0)),
        ...published,
      },
      {
        ID: 'c-api-mgmt',
        slug: 'api-management',
        name: 'API Management',
        embedding: encode(unit(1)),
        ...published,
      },
      {
        ID: 'c-cap',
        slug: 'sap-cloud-application-programming-model',
        name: 'SAP Cloud Application Programming Model',
        embedding: encode(unit(2)),
        ...published,
      },
      {
        ID: 'c-unpublished',
        slug: 'unpublished-product',
        name: 'Unpublished Product',
        embedding: encode(unit(3)),
        status: 'ACTIVE',
        publishedAt: null,
        mergedInto_ID: null,
      },
      {
        ID: 'c-merged',
        slug: 'merged-product',
        name: 'Merged Product',
        embedding: encode(unit(4)),
        status: 'MERGED',
        publishedAt: new Date().toISOString(),
        mergedInto_ID: 'c-int-suite',
      },
    ]));

    await db.run(INSERT.into('com.sap.developers.ims.ConceptEdges').entries([
      {
        ID: cds.utils.uuid(),
        source_ID: 'c-int-suite',
        target_ID: 'c-api-mgmt',
        predicate: 'relatedTo',
        confidence: 0.85,
        status: 'ACTIVE',
      },
    ]));

    await db.run(INSERT.into('com.sap.developers.ims.ConceptAliases').entries([
      { ID: cds.utils.uuid(), concept_ID: 'c-int-suite', alias: 'SAP CPI', aliasLower: 'sap cpi', source: 'NAMING_CENTER' },
      { ID: cds.utils.uuid(), concept_ID: 'c-api-mgmt', alias: 'api', aliasLower: 'api', source: 'LLM' },
      { ID: cds.utils.uuid(), concept_ID: 'c-unpublished', alias: 'Secret Legacy', aliasLower: 'secret legacy', source: 'NAMING_CENTER' },
      { ID: cds.utils.uuid(), concept_ID: 'c-merged', alias: 'Old Merged', aliasLower: 'old merged', source: 'NAMING_CENTER' },
    ]));

    await db.run(INSERT.into('com.sap.developers.ims.NamingEntries').entries([
      {
        ID: 'n-int-suite',
        requestId: '19758',
        slug: 'sap-integration-suite',
        canonicalName: 'SAP Integration Suite',
        status: 'Approved',
        nameType: 'Service',
        productCategory: 'Technology Platform',
        approvedAbbreviation: '',
        formerlyKnownAs: JSON.stringify(['SAP Cloud Platform Integration Suite']),
        relationships: JSON.stringify(['SAP BTP', 'SAP technology']),
        concept_ID: 'c-int-suite',
      },
      {
        ID: 'n-cap',
        requestId: '7815',
        slug: 'sap-cloud-application-programming-model',
        canonicalName: 'SAP Cloud Application Programming Model',
        status: 'Approved',
        nameType: 'Technology',
        productCategory: 'Technology Platform',
        approvedAbbreviation: 'CAP',
        formerlyKnownAs: JSON.stringify([]),
        relationships: JSON.stringify(['SAP BTP', 'cloud solutions from SAP']),
        concept_ID: 'c-cap',
      },
      {
        ID: 'n-unpub',
        requestId: '99999',
        slug: 'unpublished-product',
        canonicalName: 'Unpublished Product',
        status: 'Approved',
        approvedAbbreviation: 'UNP',
        concept_ID: 'c-unpublished',
      },
    ]));

    await db.run(INSERT.into('com.sap.developers.ims.NamingTermMappings').entries([
      {
        ID: cds.utils.uuid(),
        entry_ID: 'n-int-suite',
        term: 'SAP Cloud Platform Integration',
        termLower: 'sap cloud platform integration',
        kind: 'DEPRECATED_NAME',
        replacementText: 'SAP Integration Suite',
        confidence: 'HIGH',
      },
      {
        ID: cds.utils.uuid(),
        entry_ID: 'n-cap',
        term: 'CAP',
        termLower: 'cap',
        kind: 'APPROVED_ABBR',
        replacementText: 'SAP Cloud Application Programming Model',
        confidence: 'HIGH',
      },
      {
        ID: cds.utils.uuid(),
        entry_ID: 'n-cap',
        term: 'SAP CAP',
        termLower: 'sap cap',
        kind: 'INCORRECT_TERM',
        replacementText: 'CAP',
        confidence: 'HIGH',
      },
    ]));

    await db.run(INSERT.into('com.sap.developers.ims.Tutorials').entries([
      { ID: 't-int', slug: 'build-integration-flow', title: 'Build an Integration Flow' },
      { ID: 't-api', slug: 'expose-api-mgmt', title: 'Expose APIs with API Management' },
      { ID: 't-cap', slug: 'cap-bookshop-service', title: 'Build a CAP Bookshop Service' },
    ]));

    await db.run(INSERT.into('com.sap.developers.ims.TutorialConceptLinks').entries([
      { ID: cds.utils.uuid(), tutorial_ID: 't-int', concept_ID: 'c-int-suite', predicate: 'teaches', confidence: 0.9 },
      { ID: cds.utils.uuid(), tutorial_ID: 't-api', concept_ID: 'c-api-mgmt', predicate: 'teaches', confidence: 0.8 },
      { ID: cds.utils.uuid(), tutorial_ID: 't-cap', concept_ID: 'c-cap', predicate: 'teaches', confidence: 0.95 },
    ]));
  });

  afterAll(async () => {
    await db.disconnect?.();
  });

  beforeEach(() => _resetForTest());

  it('extractNamingLookupKeys keeps short SAP acronyms and multi-word n-grams while stripping stopwords', () => {
    const { qLower, keys } = extractNamingLookupKeys('How to migrate from SAP CPI to CAP');
    expect(qLower).toBe('how to migrate from sap cpi to cap');
    expect(keys).toContain('sap cpi');
    expect(keys).toContain('cap');
    expect(keys).not.toContain('sap');
    expect(keys).not.toContain('to');
    expect(keys).not.toContain('how');
  });

  it('resolveNamingConceptSeeds enforces the publish/active gate (never leaks unpublished or MERGED concepts)', async () => {
    const unpub = await resolveNamingConceptSeeds(db, 'Secret Legacy', 5);
    expect(unpub).toEqual([]);
    const unpAbbr = await resolveNamingConceptSeeds(db, 'UNP', 5);
    expect(unpAbbr).toEqual([]);
    const merged = await resolveNamingConceptSeeds(db, 'Old Merged', 5);
    expect(merged).toEqual([]);
  });

  it('computeKgSignal resolves legacy alias ("SAP CPI") even with orthogonal cosine vector and walks 1-hop edges', async () => {
    // Orthogonal vector (dim 500) yields 0 cosine similarity against every concept.
    const orthogonalEmbed = { embed: vi.fn(async () => Float32Array.from(unit(500))) };
    const signal = await computeKgSignal({ phrase: 'SAP CPI', db, embedClient: orthogonalEmbed });

    expect(signal.topConcepts.some((c) => c.slug === 'sap-integration-suite')).toBe(true);
    expect(signal.topConcepts.some((c) => c.slug === 'api-management')).toBe(true);
    expect(signal.slugScores.get('build-integration-flow')).toBeGreaterThan(0.8);
    expect(signal.slugScores.get('expose-api-mgmt')).toBeGreaterThan(0.2);
  });

  it('computeKgSignal resolves short 3-char approved abbreviation ("CAP") and incorrect term ("SAP CAP")', async () => {
    const orthogonalEmbed = { embed: vi.fn(async () => Float32Array.from(unit(500))) };

    const capSignal = await computeKgSignal({ phrase: 'CAP', db, embedClient: orthogonalEmbed });
    expect(capSignal.topConcepts[0]?.slug).toBe('sap-cloud-application-programming-model');
    expect(capSignal.slugScores.get('cap-bookshop-service')).toBeGreaterThan(0.85);

    _resetForTest();
    const badCapSignal = await computeKgSignal({
      phrase: 'how to build a SAP CAP app',
      db,
      embedClient: orthogonalEmbed,
    });
    expect(badCapSignal.topConcepts.some((c) => c.slug === 'sap-cloud-application-programming-model')).toBe(true);
    expect(badCapSignal.slugScores.get('cap-bookshop-service')).toBeGreaterThan(0.7);
  });

  it('searchKgHandler resolves deprecated NamingTermMappings ("SAP Cloud Platform Integration") for ⌘K / MCP', async () => {
    const orthogonalEmbed = { embed: vi.fn(async () => Float32Array.from(unit(500))) };
    const out = await searchKgHandler({
      db,
      embedClient: orthogonalEmbed,
      args: { term: 'SAP Cloud Platform Integration', maxConcepts: 5, maxTutorials: 5 },
    });

    expect(out.concepts.some((c) => c.slug === 'sap-integration-suite')).toBe(true);
    expect(out.tutorials.some((t) => t.slug === 'build-integration-flow')).toBe(true);
  });

  it('mergeConceptSeeds takes max score per concept ID and caps naming-only additions so cosine seeds are not crowded out', () => {
    const merged = mergeConceptSeeds(
      [{ id: 'a', slug: 'a', name: 'A', score: 0.6 }, { id: 'b', slug: 'b', name: 'B', score: 0.7 }],
      [{ id: 'a', slug: 'a', name: 'A', score: 0.95 }, { id: 'c', slug: 'c', name: 'C', score: 0.85 }],
      2,
    );
    expect(merged.map((x) => [x.id, x.score])).toEqual([['a', 0.95], ['c', 0.85]]);

    // 5 positive cosine seeds + 5 naming-only seeds with limit=5 -> at most 2 naming-only slots,
    // preserving at least 3 cosine seeds.
    const cosine5 = [1, 2, 3, 4, 5].map((i) => ({ id: `cos-${i}`, slug: `cos-${i}`, name: `Cos ${i}`, score: 0.7 - i * 0.05 }));
    const alias5 = [1, 2, 3, 4, 5].map((i) => ({ id: `nam-${i}`, slug: `nam-${i}`, name: `Nam ${i}`, score: 0.92 - i * 0.01 }));
    const capped = mergeConceptSeeds(cosine5, alias5, 5);
    expect(capped).toHaveLength(5);
    expect(capped.filter((x) => x.id.startsWith('nam-'))).toHaveLength(2);
    expect(capped.filter((x) => x.id.startsWith('cos-'))).toHaveLength(3);
  });

  it('ignores generic LLM aliases on sub-tokens and rejects 2-char tokens like "ai" from sub-phrase keys', async () => {
    const { keys } = extractNamingLookupKeys('build an ai api service');
    expect(keys).not.toContain('ai');

    // "api" is an LLM alias on c-api-mgmt: must NOT trigger on multi-word sub-token query
    const subTokenSeeds = await resolveNamingConceptSeeds(db, 'build an api service', 5);
    expect(subTokenSeeds.some((s) => s.slug === 'api-management')).toBe(false);

    // Exact full-phrase match on "api" still resolves
    const exactSeeds = await resolveNamingConceptSeeds(db, 'api', 5);
    expect(exactSeeds.some((s) => s.slug === 'api-management')).toBe(true);
  });

  it('rescues known SAP aliases/acronyms when embed() fails, while unknown queries still report embed_failed', async () => {
    const brokenEmbed = { embed: vi.fn(async () => { throw new Error('AI Core 503'); }) };

    const rescuedSignal = await computeKgSignal({ phrase: 'SAP CPI', db, embedClient: brokenEmbed });
    expect(rescuedSignal.warning).toBeUndefined();
    expect(rescuedSignal.topConcepts.some((c) => c.slug === 'sap-integration-suite')).toBe(true);
    expect(rescuedSignal.slugScores.get('build-integration-flow')).toBeGreaterThan(0.8);

    const rescuedPalette = await searchKgHandler({
      db,
      embedClient: brokenEmbed,
      args: { term: 'SAP CPI', maxConcepts: 5, maxTutorials: 5 },
    });
    expect(rescuedPalette.concepts.some((c) => c.slug === 'sap-integration-suite')).toBe(true);

    const unknownSignal = await computeKgSignal({ phrase: 'totally-unknown-flaky-query', db, embedClient: brokenEmbed });
    expect(unknownSignal.warning).toBe('embed_failed');
    expect(unknownSignal.slugScores.size).toBe(0);
  });

  it('1-hop edge walk propagates boost from a high-score cosine seed onto a lower-score linked cosine seed', async () => {
    // Query vector aligns strongly with c-int-suite (unit 0) and weakly with c-api-mgmt (unit 1).
    const q = new Array(1536).fill(0);
    q[0] = 0.99;
    q[1] = 0.1;
    const skewedEmbed = { embed: vi.fn(async () => Float32Array.from(q)) };
    const signal = await computeKgSignal({ phrase: 'integration', db, embedClient: skewedEmbed });
    const apiConcept = signal.topConcepts.find((c) => c.slug === 'api-management');
    // Without 1-hop boost over the 0.85 edge, apiConcept score would be ~0.10; with boost it is ~0.42.
    expect(apiConcept?.score).toBeGreaterThan(0.35);
  });

  it('generates valid HANA SQL with uppercase tables, double-quoted lowercase aliases, and 4x bind params', async () => {
    const calls = [];
    const mockHanaDb = {
      kind: 'hana',
      run: vi.fn(async (sql, params) => {
        calls.push({ sql, params });
        return [{ id: 'c-1', slug: 'sap-btp', name: 'SAP BTP', matched_key: 'sap btp', alias_source: 'NAMING_CENTER' }];
      }),
    };
    const out = await resolveNamingConceptSeeds(mockHanaDb, 'SAP BTP', 5);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: 'c-1', slug: 'sap-btp', score: 0.95 });
    expect(calls).toHaveLength(1);
    const { sql, params } = calls[0];
    expect(sql).toContain('COM_SAP_DEVELOPERS_IMS_CONCEPTALIASES');
    expect(sql).toContain('COM_SAP_DEVELOPERS_IMS_NAMINGTERMMAPPINGS');
    expect(sql).toContain('COM_SAP_DEVELOPERS_IMS_NAMINGENTRIES');
    expect(sql).toContain('as "id"');
    expect(sql).toContain('as "alias_source"');
    const { keys } = extractNamingLookupKeys('SAP BTP');
    expect(params).toHaveLength(keys.length * 4);
  });
});

// ---------------------------------------------------------------------------
// Phase 2: Merge-on-Write Canonicalization + Automated Linking
// ---------------------------------------------------------------------------

describe('Phase 2 — Merge-on-write Naming Center canonicalization & consolidation linking (#3480)', () => {
  let db;

  beforeAll(async () => {
    cds.env.requires.db = { kind: 'sqlite', credentials: { url: ':memory:' } };
    db = await cds.connect.to('db');
    await cds.deploy(cds.model || 'db/schema.cds').to(db);

    await db.run(INSERT.into('com.sap.developers.ims.Concepts').entries([
      {
        ID: 'c-btp',
        slug: 'sap-business-technology-platform',
        name: 'SAP Business Technology Platform',
        embedding: encode(unit(10)),
        status: 'ACTIVE',
      },
    ]));

    await db.run(INSERT.into('com.sap.developers.ims.ConceptAliases').entries([
      {
        ID: cds.utils.uuid(),
        concept_ID: 'c-btp',
        alias: 'SAP Cloud Platform',
        aliasLower: 'sap cloud platform',
        source: 'NAMING_CENTER',
      },
    ]));

    await db.run(INSERT.into('com.sap.developers.ims.NamingEntries').entries([
      {
        ID: 'n-btp',
        requestId: '16248',
        slug: 'sap-business-technology-platform',
        canonicalName: 'SAP Business Technology Platform',
        status: 'Approved',
        approvedAbbreviation: 'SAP BTP',
        concept_ID: 'c-btp',
      },
      {
        ID: 'n-joule-unlinked',
        requestId: '22001',
        slug: 'joule',
        canonicalName: 'Joule',
        status: 'Approved',
        definition: 'SAP generative AI copilot.',
        formerlyKnownAs: JSON.stringify([]),
        concept_ID: null,
      },
    ]));

    await db.run(INSERT.into('com.sap.developers.ims.NamingTermMappings').entries([
      {
        ID: cds.utils.uuid(),
        entry_ID: 'n-btp',
        term: 'SAP BTP',
        termLower: 'sap btp',
        kind: 'APPROVED_ABBR',
        replacementText: 'SAP Business Technology Platform',
        confidence: 'HIGH',
      },
      {
        ID: cds.utils.uuid(),
        entry_ID: 'n-joule-unlinked',
        term: 'SAP Joule',
        termLower: 'sap joule',
        kind: 'INCORRECT_TERM',
        replacementText: 'Joule',
        confidence: 'HIGH',
      },
    ]));
  });

  afterAll(async () => {
    await db.disconnect?.();
  });

  it('resolves legacy alias ("SAP Cloud Platform") & abbr ("SAP BTP") to existing Concept without calling embed()', async () => {
    const registry = await loadConceptRegistry(db);
    const embedMock = vi.fn(async () => [Float32Array.from(unit(99))]);

    const res = await resolveConceptCandidates({
      candidates: [
        { slug: 'sap-cloud-platform', name: 'SAP Cloud Platform', confidence: 0.9 },
        { slug: 'sap-btp', name: 'SAP BTP', confidence: 0.85 },
      ],
      registry,
      embed: embedMock,
      embeddingModel: 'text-embedding-3-small',
      mergeThreshold: 0.85,
    });

    expect(embedMock).not.toHaveBeenCalled();
    expect(res.pendingMints).toEqual([]);
    expect(res.counters.merged).toBe(2);
    expect(res.resolved.map((r) => [r.slug, r.conceptId, r.action])).toEqual([
      ['sap-cloud-platform', 'c-btp', 'merged'],
      ['sap-btp', 'c-btp', 'merged'],
    ]);
  });

  it('canonicalizes an unlinked incorrect term ("SAP Joule" -> "Joule") and auto-links NamingEntries.concept_ID on mint', async () => {
    const registry = await loadConceptRegistry(db);
    const embedMock = vi.fn(async () => [Float32Array.from(unit(42))]);

    const res = await resolveConceptCandidates({
      candidates: [{ slug: 'sap-joule', name: 'SAP Joule', confidence: 0.9 }],
      registry,
      embed: embedMock,
      embeddingModel: 'text-embedding-3-small',
      mergeThreshold: 0.85,
    });

    expect(embedMock).toHaveBeenCalledWith(['Joule'], 'text-embedding-3-small');
    expect(res.pendingMints).toHaveLength(1);
    expect(res.pendingMints[0].slug).toBe('joule');
    expect(res.pendingMints[0].name).toBe('Joule');
    expect(res.pendingMints[0].namingEntryId).toBe('n-joule-unlinked');

    const minted = await insertMintedConcept({
      db,
      entry: {
        ...res.pendingMints[0],
        lastSeenAt: new Date().toISOString(),
      },
    });
    expect(minted.action).toBe('minted');

    const [linkedRow] = await db.run(
      SELECT.from('com.sap.developers.ims.NamingEntries').columns('concept_ID').where({ ID: 'n-joule-unlinked' }),
    );
    expect(linkedRow.concept_ID).toBe(minted.ID);
  });

  it('linkConceptsToNaming tracks newlyLinkedCount cleanly so repeated runs are no-ops', async () => {
    const first = await linkConceptsToNaming({ db, commit: true });
    expect(first.linkedCount).toBeGreaterThanOrEqual(2);
    expect(first.descriptionsSeeded).toBeGreaterThanOrEqual(1); // Joule got its DRAFT description

    const second = await linkConceptsToNaming({ db, commit: true });
    expect(second.newlyLinkedCount).toBe(0);
    expect(second.namesAlignedCount).toBe(0);
    expect(second.aliasesInserted).toBe(0);
  });

  it('runConsolidateConcepts invokes linkConceptsToNaming and skips graphRebuild on steady-state no-op', async () => {
    await db.run(
      INSERT.into('com.sap.developers.ims.KnowledgeGraphSettings').entries({
        ID: 'singleton',
        enabled: true,
        mergeSimThreshold: 0.99,
      }),
    );

    const linkSpy = vi.fn(async () => ({
      conceptsChecked: 2,
      linkedCount: 2,
      newlyLinkedCount: 0,
      namesAlignedCount: 0,
      descriptionsSeeded: 0,
      aliasesInserted: 0,
      dryRun: false,
    }));

    const summary = await runConsolidateConcepts({ db, linkConceptsToNaming: linkSpy });
    expect(linkSpy).toHaveBeenCalledTimes(1);
    expect(summary.namingLinked).toBe(0);
    expect(summary.namingAliasesInserted).toBe(0);
    expect(summary.mergesPerformed).toBe(0);
    expect(summary.durationMs).toBe(0); // graphRebuild skipped
  });

  it('enforces merge-on-write guardrails: ignores LLM aliases, 2-char abbreviations, and unlinked non-bundle entries', async () => {
    await db.run(INSERT.into('com.sap.developers.ims.ConceptAliases').entries([
      { ID: cds.utils.uuid(), concept_ID: 'c-btp', alias: 'cloud platform', aliasLower: 'cloud platform', source: 'LLM' },
    ]));
    await db.run(INSERT.into('com.sap.developers.ims.NamingEntries').entries([
      {
        ID: 'n-non-dev',
        requestId: '55555',
        slug: 'consulting-ai-service',
        canonicalName: 'Consulting AI Service',
        status: 'Approved',
        approvedAbbreviation: 'AI',
        isInLocalBundle: false,
        concept_ID: null,
      },
    ]));

    const registry = await loadConceptRegistry(db);
    // LLM alias must NOT be in aliasToConcept
    expect(registry.aliasToConcept.has('cloud platform')).toBe(false);
    // 2-char abbreviation and non-bundle unlinked canonical name must NOT be in namingCanonicalByTerm
    expect(registry.namingCanonicalByTerm.has('ai')).toBe(false);
    expect(registry.namingCanonicalByTerm.has('consulting ai service')).toBe(false);
  });

  it('does NOT flip-flop NamingEntries.concept_ID when two ACTIVE concepts resolve to one NamingEntry, and real runConsolidateConcepts skips rebuild on run 2', async () => {
    // Two active concepts both resolve to the same unlinked NamingEntries row:
    //   c-cap-full ("SAP Cloud Application Programming Model") — priority 1 (exact canonicalName)
    //   c-cap-abbr ("CAP") — priority 3 (exact approvedAbbreviation)
    await db.run(INSERT.into('com.sap.developers.ims.Concepts').entries([
      { ID: 'c-cap-abbr', slug: 'cap', name: 'CAP', embedding: encode(unit(70)), status: 'ACTIVE' },
      { ID: 'c-cap-full', slug: 'sap-cloud-application-programming-model', name: 'SAP Cloud Application Programming Model', embedding: encode(unit(71)), status: 'ACTIVE' },
    ]));
    await db.run(INSERT.into('com.sap.developers.ims.NamingEntries').entries([
      {
        ID: 'n-cap-shared',
        requestId: '7815',
        slug: 'sap-cloud-application-programming-model',
        canonicalName: 'SAP Cloud Application Programming Model',
        status: 'Approved',
        approvedAbbreviation: 'CAP',
        concept_ID: null,
      },
    ]));

    // Run 1: exact canonical-name concept deterministically wins the link
    const run1 = await linkConceptsToNaming({ db, commit: true });
    expect(run1.newlyLinkedCount).toBe(1);
    const [afterRun1] = await db.run(
      SELECT.from('com.sap.developers.ims.NamingEntries').columns('concept_ID').where({ ID: 'n-cap-shared' }),
    );
    expect(afterRun1.concept_ID).toBe('c-cap-full');

    // Run 2 & Run 3: zero flip-flop, newlyLinkedCount === 0, link remains on c-cap-full
    const run2 = await linkConceptsToNaming({ db, commit: true });
    expect(run2.newlyLinkedCount).toBe(0);
    expect(run2.namesAlignedCount).toBe(0);
    expect(run2.aliasesInserted).toBe(0);

    const run3 = await linkConceptsToNaming({ db, commit: true });
    expect(run3.newlyLinkedCount).toBe(0);
    const [afterRun3] = await db.run(
      SELECT.from('com.sap.developers.ims.NamingEntries').columns('concept_ID').where({ ID: 'n-cap-shared' }),
    );
    expect(afterRun3.concept_ID).toBe('c-cap-full');

    // Real (unmocked) linkConceptsToNaming inside runConsolidateConcepts skips graphRebuild on steady-state
    const summary = await runConsolidateConcepts({ db });
    expect(summary.namingLinked).toBe(0);
    expect(summary.namingAliasesInserted).toBe(0);
    expect(summary.mergesPerformed).toBe(0);
    expect(summary.durationMs).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Phase 3: Scoped Naming Center RDF Projection
// ---------------------------------------------------------------------------

describe('Phase 3 — Scoped Naming Center RDF projection (#3480)', () => {
  it('buildConceptNamingTriples emits public-safe metadata, deduped :altLabel, filtered :partOfPortfolio, and :canonicalConcept', () => {
    const activeConcepts = new Set(['sap-btp', 'sap-build', 'sap-build-apps']);

    const triples = buildConceptNamingTriples({
      activeConcepts,
      conceptAliases: [
        { concept_slug: 'sap-btp', alias: 'SAP Cloud Platform' },
        { concept_slug: 'sap-btp', alias: 'SAP BTP' }, // overlaps with approvedAbbreviation -> deduped
        { concept_slug: 'retired-concept', alias: 'Should Not Emit' },
      ],
      namingEntries: [
        {
          concept_slug: 'sap-btp',
          requestId: '16248',
          slug: 'sap-business-technology-platform',
          canonicalName: 'SAP Business Technology Platform',
          nameType: 'Technology',
          productCategory: 'Technology Platform',
          approvedAbbreviation: 'SAP BTP',
          formerlyKnownAs: ['SAP Cloud Platform'],
          relationships: ['SAP technology', 'cloud solutions from SAP'], // denylisted mega-hubs
          // Author-only fields deliberately passed to prove strict visibility boundary:
          usageGuidance: 'INTERNAL SECRET GUIDANCE',
          incorrectTermsRaw: 'SBAIP; SAP BTP Cloud',
          brandUrl: 'https://brand.sap.com/naming-center/requests/16248',
        },
        {
          concept_slug: 'sap-build',
          requestId: '18001',
          slug: 'sap-build',
          canonicalName: 'SAP Build',
          nameType: 'Software',
          productCategory: 'Technology Platform',
          approvedAbbreviation: '',
          formerlyKnownAs: [],
          relationships: ['SAP BTP', 'SAP Services and Support', 'Unlinked Product'],
        },
        {
          concept_slug: 'sap-build-apps',
          requestId: '18002',
          slug: 'sap-build-apps',
          canonicalName: 'SAP Build Apps',
          nameType: 'Service',
          productCategory: 'Technology Platform',
          approvedAbbreviation: '',
          formerlyKnownAs: ['SAP AppGyver'],
          relationships: ['SAP Build', 'SAP BTP', 'special names'],
        },
        {
          concept_slug: 'merged-concept',
          requestId: '999',
          canonicalName: 'Merged Concept',
          relationships: ['SAP BTP'],
        },
      ],
      productSlugs: ['sap-build-apps', 'sap-appgyver', 'sap-btp', 'unmatched-product'],
    });

    // Public-safe literals
    expect(triples).toContain(`<${KG}concept/sap-btp> <${KG}namingRequestId> "16248" .`);
    expect(triples).toContain(`<${KG}concept/sap-btp> <${KG}nameType> "Technology" .`);
    expect(triples).toContain(`<${KG}concept/sap-btp> <${KG}productCategory> "Technology Platform" .`);
    expect(triples).toContain(`<${KG}concept/sap-btp> <${KG}approvedAbbreviation> "SAP BTP" .`);

    // Deduplicated :altLabel
    const btpAltLabels = triples.filter((t) => t.startsWith(`<${KG}concept/sap-btp> <${IMS_ALT_LABEL}>`));
    expect(btpAltLabels).toHaveLength(2); // "SAP Cloud Platform" and "SAP BTP" once each
    expect(triples).toContain(`<${KG}concept/sap-build-apps> <${IMS_ALT_LABEL}> "SAP AppGyver" .`);

    // Strict visibility boundary — author-only fields NEVER appear in RDF
    const joined = triples.join('\n');
    expect(joined).not.toContain('INTERNAL SECRET GUIDANCE');
    expect(joined).not.toContain('SBAIP');
    expect(joined).not.toContain('brand.sap.com');
    expect(joined).not.toContain('retired-concept');
    expect(joined).not.toContain('merged-concept');

    // Filtered :partOfPortfolio edges between linked ACTIVE concepts only
    expect(triples).toContain(`<${KG}concept/sap-build> <${IMS_PART_OF_PORTFOLIO}> <${KG}concept/sap-btp> .`);
    expect(triples).toContain(`<${KG}concept/sap-build-apps> <${IMS_PART_OF_PORTFOLIO}> <${KG}concept/sap-build> .`);
    expect(triples).toContain(`<${KG}concept/sap-build-apps> <${IMS_PART_OF_PORTFOLIO}> <${KG}concept/sap-btp> .`);

    // Denylist & unlinked products produce zero edges
    expect(PORTFOLIO_UMBRELLA_DENYLIST.has('sap services and support')).toBe(true);
    expect(PORTFOLIO_UMBRELLA_DENYLIST.has('sap technology')).toBe(true);
    expect(PORTFOLIO_UMBRELLA_DENYLIST.has('special names')).toBe(true);
    const portfolioEdges = triples.filter((t) => t.includes(`<${IMS_PART_OF_PORTFOLIO}>`));
    expect(portfolioEdges).toHaveLength(3);

    // software-product> tag -> canonical ACTIVE Concept bridge
    expect(triples).toContain(`<${KG}product/sap-build-apps> <${IMS_CANONICAL_CONCEPT}> <${KG}concept/sap-build-apps> .`);
    expect(triples).toContain(`<${KG}product/sap-appgyver> <${IMS_CANONICAL_CONCEPT}> <${KG}concept/sap-build-apps> .`);
    expect(triples).toContain(`<${KG}product/sap-btp> <${IMS_CANONICAL_CONCEPT}> <${KG}concept/sap-btp> .`);
    expect(joined).not.toContain('unmatched-product');
  });

  it('projectFromFixtures wires Section 17 when conceptNaming is provided and stays silent when omitted', async () => {
    const base = {
      concepts: [{ slug: 'sap-btp', name: 'SAP BTP', status: 'ACTIVE' }],
      links: [],
      edges: [],
      tutorials: [{ slug: 'btp-intro', missions: [], tags: ['software-product>sap-btp'] }],
      missions: [],
      coCompletions: {},
    };

    const withoutNaming = [];
    for await (const b of projectFromFixtures(base)) withoutNaming.push(...b);
    expect(withoutNaming.some((t) => t.includes(IMS_CANONICAL_CONCEPT))).toBe(false);

    const withNaming = [];
    for await (const b of projectFromFixtures({
      ...base,
      conceptNaming: {
        aliases: [{ concept_slug: 'sap-btp', alias: 'SAP Cloud Platform' }],
        entries: [{ concept_slug: 'sap-btp', requestId: '16248', canonicalName: 'SAP Business Technology Platform' }],
      },
    })) withNaming.push(...b);

    expect(withNaming).toContain(`<${KG}concept/sap-btp> <${IMS_ALT_LABEL}> "SAP Cloud Platform" .`);
    expect(withNaming).toContain(`<${KG}concept/sap-btp> <${KG}namingRequestId> "16248" .`);
    expect(withNaming).toContain(`<${KG}product/sap-btp> <${IMS_CANONICAL_CONCEPT}> <${KG}concept/sap-btp> .`);
  });

  it('projectTriples loads ConceptAliases + linked NamingEntries from CDS DB and emits Section 17 triples', async () => {
    // Use a file-backed SQLite DB so loadFixtures()'s Promise.all reads
    // (Devtoberfest/TechEd) all share the same deployed schema across pool connections.
    const tmpFile = path.join(os.tmpdir(), `kg-naming-proj-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite`);
    delete cds.services.db;
    cds.env.requires.db = { kind: 'sqlite', credentials: { url: tmpFile } };
    const memDb = await cds.connect.to('db');
    await cds.deploy(cds.model || 'db/schema.cds').to(memDb);

    try {
      await memDb.run(INSERT.into('com.sap.developers.ims.Concepts').entries([
        { ID: 'c1', slug: 'sap-btp', name: 'SAP Business Technology Platform', status: 'ACTIVE' },
        { ID: 'c2', slug: 'sap-build', name: 'SAP Build', status: 'ACTIVE' },
      ]));
      await memDb.run(INSERT.into('com.sap.developers.ims.ConceptAliases').entries([
        { ID: cds.utils.uuid(), concept_ID: 'c1', alias: 'SAP Cloud Platform', aliasLower: 'sap cloud platform', source: 'NAMING_CENTER' },
      ]));
      await memDb.run(INSERT.into('com.sap.developers.ims.NamingEntries').entries([
        {
          ID: 'ne1',
          requestId: '16248',
          slug: 'sap-business-technology-platform',
          canonicalName: 'SAP Business Technology Platform',
          status: 'Approved',
          nameType: 'Technology',
          productCategory: 'Technology Platform',
          approvedAbbreviation: 'SAP BTP',
          formerlyKnownAs: JSON.stringify(['SAP Cloud Platform']),
          relationships: JSON.stringify(['SAP technology']),
          concept_ID: 'c1',
        },
        {
          ID: 'ne2',
          requestId: '18001',
          slug: 'sap-build',
          canonicalName: 'SAP Build',
          status: 'Approved',
          nameType: 'Software',
          productCategory: 'Technology Platform',
          formerlyKnownAs: JSON.stringify([]),
          relationships: JSON.stringify(['SAP BTP', 'SAP Services and Support']),
          concept_ID: 'c2',
        },
        {
          ID: 'ne3',
          requestId: '99999',
          slug: 'unlinked-service',
          canonicalName: 'Unlinked Consulting Service',
          status: 'Approved',
          relationships: JSON.stringify(['SAP BTP']),
          concept_ID: null,
        },
      ]));
      await memDb.run(INSERT.into('com.sap.developers.ims.Tutorials').entries([
        { ID: 'tut1', slug: 'intro-sap-build', title: 'Intro to SAP Build' },
      ]));
      await memDb.run(INSERT.into('com.sap.developers.ims.Tags').entries([
        { ID: 'tag1', name: 'software-product>sap-build' },
      ]));
      await memDb.run(INSERT.into('com.sap.developers.ims.TutorialTags').entries([
        { tutorial_ID: 'tut1', tag_ID: 'tag1' },
      ]));

      const allTriples = [];
      for await (const batch of projectTriples({ db: memDb })) {
        allTriples.push(...batch);
      }

      expect(allTriples).toContain(`<${KG}concept/sap-btp> <${IMS_ALT_LABEL}> "SAP Cloud Platform" .`);
      expect(allTriples).toContain(`<${KG}concept/sap-btp> <${IMS_ALT_LABEL}> "SAP BTP" .`);
      expect(allTriples).toContain(`<${KG}concept/sap-build> <${IMS_PART_OF_PORTFOLIO}> <${KG}concept/sap-btp> .`);
      expect(allTriples).toContain(`<${KG}product/sap-build> <${IMS_CANONICAL_CONCEPT}> <${KG}concept/sap-build> .`);
      expect(allTriples.join('\n')).not.toContain('unlinked-service');
    } finally {
      await memDb.disconnect?.();
      try { fs.unlinkSync(tmpFile); } catch { /* best-effort cleanup */ }
    }
  });
});
