// test/unit/naming-center-rag.test.js
//
// Issue #3446: Unit tests for SAP Naming Center embeddings, RAG, and
// bidirectional Old Name <-> New Name search across:
//   - buildNamingEmbeddingText() public-safe visibility boundary
//   - runNamingEmbeddingBackfill() (SQLite Node path + HANA DB-native VECTOR_EMBEDDING
//     over TUTORIALS_AICORE + graceful fallback to Node TO_REAL_VECTOR)
//   - syncNamingCatalog() embedding invalidation on contentHash change
//   - AdminService.seedNamingEmbeddings action
//   - Bidirectional expandQueryWithNaming() (old -> new AND new -> old)
//   - Bidirectional SearchService.SearchableItems keyword search (old name finds
//     new-name tutorials AND new name finds old-name tutorials)
//   - lookupNamingTerms() semantic vector fallback (public vs author boundary)
//   - semanticSearch() bidirectional query expansion + naming corpus
//   - Joule lookupSapTerm tool registration, live system prompt, dispatch, and A2A skill

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import cds from '@sap/cds';
import { syncNamingCatalog } from '../../srv/lib/naming/naming-sync.js';
import {
  invalidateNamingBundleCache,
  expandQueryWithNaming,
  lookupNamingTerms,
  _setTestNamingEmbedClient,
} from '../../srv/lib/naming/naming-queries.js';
import {
  buildNamingEmbeddingText,
  resolveHanaEmbeddingModel,
  runNamingEmbeddingBackfill,
  _setTestEmbedClient as setNamingJobEmbed,
  _resetForTest as resetNamingJob,
} from '../../srv/jobs/naming-embedding-job.js';
import {
  semanticSearch,
  _setTestEmbedClient as setSemanticEmbed,
  _resetForTest as resetSemantic,
} from '../../srv/lib/semantic-search.js';
import {
  buildToolRegistry,
  buildSystemPromptLines,
  dispatchTool,
} from '../../srv/lib/chat-orchestrator.js';
import { buildSystemPrompt } from '../../srv/lib/chat-context.js';
import { SKILL_TOOL_MAP } from '../../srv/lib/a2a/skills.js';

const { test } = cds;
test.in(__dirname, '..', '..');
const { GET, POST } = test('serve', 'all', '--in-memory');

const ADMIN_AUTH = { auth: { username: 'admin', password: 'admin' } };
const DIMS = 1536;

function unitVec(dim) {
  const v = new Float32Array(DIMS);
  v[dim] = 1;
  return v;
}

const SAMPLE_ROWS = [
  {
    status: 'Approved',
    canonicalName: 'SAP Integration Suite',
    requestId: '19758',
    brandUrl: 'https://brand.sap.com/naming-center/requests/19758',
    ppmsNumber: '73554900100800003241',
    descriptors: '(none); services; suite',
    relationshipRaw: 'SAP technology; SAP HANA',
    usageNotes: 'INTERNAL_USAGE_NOTES_DO_NOT_LEAK',
    definition: 'A comprehensive suite of cloud integration services connecting SAP and third-party landscapes.',
    usageGuidance: 'INTERNAL_USAGE_GUIDANCE_DO_NOT_LEAK',
    namingHistory: 'This name fully replaced SAP Cloud Platform Integration Suite, effective January 27, 2021.',
    incorrectTermsRaw: 'SAP BTP Integration Suite; INTERNAL_INCORRECT_TERM',
    approvedAbbreviation: '',
    trademark: '',
    translatable: 'No',
    translationNote: 'INTERNAL_TRANSLATION_NOTE',
    onPriceList: 'Yes',
    nameType: 'Service',
    productCategory: 'Technology Platform',
    industryLob: 'Application Development and Integration',
    approvedDateRaw: 'Sep. 08, 2026 06:54 AM',
  },
  {
    status: 'Approved',
    canonicalName: 'SAP alert notification service on SAP platform',
    requestId: '10022#29152',
    brandUrl: 'https://brand.sap.com/naming-center/requests/10022#29152',
    ppmsNumber: '',
    descriptors: 'service',
    relationshipRaw: 'SAP Business AI Platform',
    usageNotes: 'Unbranded lowercase service name.',
    definition: 'Delivers real-time event alerts and operational notifications to subscribed channels.',
    usageGuidance: 'Use lowercase for alert notification service.',
    namingHistory: 'This name fully replaced SAP Alert Notification Service on SAP BTP "https://brand.sap.com/naming-center/requests/19632", Nov-2026',
    incorrectTermsRaw: 'SAP DevOps alert notification',
    approvedAbbreviation: '',
    trademark: '',
    translatable: 'Yes',
    translationNote: '',
    onPriceList: 'No',
    nameType: 'Service',
    productCategory: 'Technology Platform',
    industryLob: 'Cross Line Of Business',
    approvedDateRaw: 'Nov. 12, 2026 10:00 AM',
  },
];

describe('SAP Naming Center Embeddings, RAG & Bidirectional Search (#3446)', () => {
  beforeEach(async () => {
    const db = await cds.connect.to('db');
    const {
      NamingEntries,
      NamingTermMappings,
      NamingImportRuns,
      Tutorials,
    } = cds.entities('com.sap.developers.ims');

    await DELETE.from(NamingTermMappings);
    await DELETE.from(NamingEntries);
    await DELETE.from(NamingImportRuns);
    await DELETE.from(Tutorials).where({ ID: { in: ['tid-3446-old', 'tid-3446-new'] } });
    invalidateNamingBundleCache();
    resetNamingJob();
    _setTestNamingEmbedClient(null);
    await resetSemantic();

    await syncNamingCatalog({
      db,
      entities: { NamingEntries, NamingTermMappings, NamingImportRuns },
      rows: SAMPLE_ROWS,
      commit: true,
    });
  });

  afterEach(async () => {
    resetNamingJob();
    _setTestNamingEmbedClient(null);
    await resetSemantic();
    invalidateNamingBundleCache();
  });

  // ── 1. Public-safe embedding text builder ────────────────────────────────
  describe('buildNamingEmbeddingText', () => {
    it('includes public-safe fields including formerlyKnownAs and excludes all author-only fields', () => {
      const text = buildNamingEmbeddingText({
        canonicalName: 'SAP Integration Suite',
        approvedAbbreviation: 'IS',
        nameType: 'Service',
        productCategory: 'Technology Platform',
        descriptors: 'suite',
        formerlyKnownAs: ['SAP Cloud Platform Integration Suite'],
        definition: 'Connects enterprise systems.',
        usageGuidance: 'INTERNAL_USAGE_GUIDANCE_DO_NOT_LEAK',
        usageNotes: 'INTERNAL_USAGE_NOTES_DO_NOT_LEAK',
        incorrectTermsRaw: 'INTERNAL_INCORRECT_TERM',
        brandUrl: 'https://brand.sap.com/naming-center/requests/19758',
        ppmsNumber: '73554900100800003241',
        translationNote: 'INTERNAL_TRANSLATION_NOTE',
      });

      expect(text).toContain('SAP Integration Suite (IS)');
      expect(text).toContain('Formerly known as: SAP Cloud Platform Integration Suite');
      expect(text).toContain('Connects enterprise systems.');
      expect(text).not.toContain('INTERNAL_USAGE_GUIDANCE_DO_NOT_LEAK');
      expect(text).not.toContain('INTERNAL_USAGE_NOTES_DO_NOT_LEAK');
      expect(text).not.toContain('INTERNAL_INCORRECT_TERM');
      expect(text).not.toContain('brand.sap.com');
      expect(text).not.toContain('73554900100800003241');
      expect(text).not.toContain('INTERNAL_TRANSLATION_NOTE');
    });

    it('version-qualifies HANA AI Core embedding model names safely', () => {
      expect(resolveHanaEmbeddingModel('text-embedding-3-small')).toBe('text-embedding-3-small.1');
      expect(resolveHanaEmbeddingModel('text-embedding-3-small.2')).toBe('text-embedding-3-small.2');
      expect(resolveHanaEmbeddingModel("bad'; DROP TABLE x;--")).toBe('text-embedding-3-small.1');
    });
  });

  // ── 2. Embedding backfill job (SQLite + HANA DB-native + fallback) ───────
  describe('runNamingEmbeddingBackfill', () => {
    it('backfills SQLite Float32 BLOBs, skips already-embedded rows, and supports AdminService.seedNamingEmbeddings', async () => {
      const embeddedTexts = [];
      setNamingJobEmbed(async (inputs) => {
        embeddedTexts.push(...inputs);
        return inputs.map((t) => (t.includes('alert notification') ? unitVec(1) : unitVec(0)));
      });

      const first = await runNamingEmbeddingBackfill('test-1', { batchLimit: 1 });
      expect(first).toMatchObject({ processed: 1, embedded: 1, failed: 0, remaining: 1, mode: 'sqlite-node' });

      // Second pass via AdminService action finishes remaining row
      const { status, data } = await POST('/admin/seedNamingEmbeddings', { batchLimit: 10 }, ADMIN_AUTH);
      expect(status).toBe(200);
      expect(data).toMatchObject({ processed: 1, embedded: 1, failed: 0, remaining: 0, mode: 'sqlite-node' });

      // Third pass is a no-op
      const third = await runNamingEmbeddingBackfill('test-3');
      expect(third).toMatchObject({ processed: 0, embedded: 0, remaining: 0 });

      // Verify no author-only strings ever reached the embedding client
      for (const t of embeddedTexts) {
        expect(t).not.toContain('INTERNAL_USAGE_GUIDANCE_DO_NOT_LEAK');
        expect(t).not.toContain('INTERNAL_USAGE_NOTES_DO_NOT_LEAK');
      }
    });

    it('uses HANA DB-native VECTOR_EMBEDDING over TUTORIALS_AICORE by default on HANA', async () => {
      const calls = [];
      const fakeHanaDb = {
        kind: 'hana',
        run: vi.fn(async (sql, params) => {
          calls.push({ sql: String(sql), params });
          if (String(sql).includes('SELECT TOP')) {
            return [
              {
                ID: 'id-1',
                CANONICALNAME: 'SAP Integration Suite',
                APPROVEDABBREVIATION: '',
                NAMETYPE: 'Service',
                PRODUCTCATEGORY: 'Technology Platform',
                DESCRIPTORS: 'suite',
                FORMERLYKNOWNAS: JSON.stringify(['SAP Cloud Platform Integration Suite']),
                DEFINITION: 'Cloud integration suite.',
              },
            ];
          }
          if (String(sql).includes('COUNT(*)')) return [{ CNT: 0 }];
          return 1;
        }),
      };

      const res = await runNamingEmbeddingBackfill('hana-native', { db: fakeHanaDb });
      expect(res).toMatchObject({ processed: 1, embedded: 1, failed: 0, remaining: 0, mode: 'hana-db-native' });

      const updateCall = calls.find((c) => c.sql.includes('UPDATE "COM_SAP_DEVELOPERS_IMS_NAMINGENTRIES"'));
      expect(updateCall).toBeDefined();
      expect(updateCall.sql).toContain('VECTOR_EMBEDDING(');
      expect(updateCall.sql).toContain("'DOCUMENT'");
      expect(updateCall.sql).toContain("'text-embedding-3-small.1'");
      expect(updateCall.sql).toContain('TUTORIALS_AICORE');
      expect(updateCall.params.some((p) => String(p).includes('Formerly known as: SAP Cloud Platform Integration Suite'))).toBe(true);
    });

    it('falls back cleanly to Node embed() + TO_REAL_VECTOR when TUTORIALS_AICORE fails on HANA', async () => {
      setNamingJobEmbed(async (inputs) => inputs.map(() => unitVec(0)));

      const calls = [];
      const fakeHanaDb = {
        kind: 'hana',
        run: vi.fn(async (sql, params) => {
          calls.push({ sql: String(sql), params });
          if (String(sql).includes('SELECT TOP')) {
            return [{ ID: 'id-fb', CANONICALNAME: 'SAP Integration Suite', DEFINITION: 'Integration.' }];
          }
          if (String(sql).includes('VECTOR_EMBEDDING(')) {
            throw new Error('insufficient privilege: TUTORIALS_AICORE');
          }
          if (String(sql).includes('COUNT(*)')) return [{ CNT: 0 }];
          return 1;
        }),
      };

      const res = await runNamingEmbeddingBackfill('hana-fallback', { db: fakeHanaDb });
      expect(res).toMatchObject({ processed: 1, embedded: 1, failed: 0, remaining: 0, mode: 'hana-node-fallback' });
      const fallbackUpdate = calls.find((c) => c.sql.includes('TO_REAL_VECTOR(?)'));
      expect(fallbackUpdate).toBeDefined();
    });

    it('invalidates cached embeddings in syncNamingCatalog when contentHash changes, but preserves unchanged rows', async () => {
      setNamingJobEmbed(async (inputs) => inputs.map(() => unitVec(0)));
      await runNamingEmbeddingBackfill('seed-before-sync');

      const db = await cds.connect.to('db');
      const { NamingEntries, NamingTermMappings, NamingImportRuns } = cds.entities('com.sap.developers.ims');

      // Mutate only the first row's definition; second row stays unchanged.
      const modifiedRows = [
        { ...SAMPLE_ROWS[0], definition: 'Updated authoritative integration suite definition.' },
        SAMPLE_ROWS[1],
      ];
      await syncNamingCatalog({
        db,
        entities: { NamingEntries, NamingTermMappings, NamingImportRuns },
        rows: modifiedRows,
        commit: true,
      });

      const afterSync = await runNamingEmbeddingBackfill('re-embed-after-sync');
      // Only the 1 modified row should need re-embedding!
      expect(afterSync).toMatchObject({ processed: 1, embedded: 1, remaining: 0 });
    });
  });

  // ── 3. Bidirectional Old Name <-> New Name expansion & search ────────────
  describe('Bidirectional Old Name <-> New Name search', () => {
    it('expands old name -> new canonical name AND new canonical name -> old name', async () => {
      // Old -> New
      const oldToNew = await expandQueryWithNaming('How to configure SAP Cloud Platform Integration Suite');
      expect(oldToNew.replacements).toHaveLength(1);
      expect(oldToNew.replacements[0]).toMatchObject({
        matchedTerm: 'SAP Cloud Platform Integration Suite',
        canonicalName: 'SAP Integration Suite',
      });
      expect(oldToNew.expandedQuery).toContain('SAP Integration Suite');
      expect(oldToNew.queryVariants).toContain('How to configure SAP Cloud Platform Integration Suite');
      expect(oldToNew.queryVariants).toContain('How to configure SAP Integration Suite');

      // New -> Old (vice versa!)
      const newToOld = await expandQueryWithNaming('How to configure SAP Integration Suite');
      expect(newToOld.reverseAliases.length).toBeGreaterThanOrEqual(1);
      expect(newToOld.reverseAliases.some((a) => a.formerName === 'SAP Cloud Platform Integration Suite')).toBe(true);
      expect(newToOld.expandedQuery).toContain('SAP Cloud Platform Integration Suite');
      expect(newToOld.queryVariants).toContain('How to configure SAP Integration Suite');
      expect(newToOld.queryVariants).toContain('How to configure SAP Cloud Platform Integration Suite');
    });

    it('SearchService.SearchableItems finds BOTH old-name and new-name tutorials regardless of which name is searched', async () => {
      const { Tutorials } = cds.entities('com.sap.developers.ims');
      await INSERT.into(Tutorials).entries([
        {
          ID: 'tid-3446-old',
          slug: 'legacy-cpi-tutorial',
          title: 'Connect with SAP Cloud Platform Integration Suite',
          description: 'Step-by-step legacy integration tutorial.',
          status: 'ACTIVE',
        },
        {
          ID: 'tid-3446-new',
          slug: 'modern-is-tutorial',
          title: 'Build Flows in SAP Integration Suite',
          description: 'Step-by-step modern integration tutorial.',
          status: 'ACTIVE',
        },
      ]);

      // Search with OLD name -> finds BOTH legacy AND modern tutorials!
      const oldRes = await GET(`/search/SearchableItems?$search=${encodeURIComponent('SAP Cloud Platform Integration Suite')}`);
      expect(oldRes.status).toBe(200);
      const oldSlugs = (oldRes.data?.value || []).map((r) => r.slug);
      expect(oldSlugs).toContain('legacy-cpi-tutorial');
      expect(oldSlugs).toContain('modern-is-tutorial');

      // Search with NEW name -> finds BOTH modern AND legacy tutorials!
      const newRes = await GET(`/search/SearchableItems?$search=${encodeURIComponent('SAP Integration Suite')}`);
      expect(newRes.status).toBe(200);
      const newSlugs = (newRes.data?.value || []).map((r) => r.slug);
      expect(newSlugs).toContain('modern-is-tutorial');
      expect(newSlugs).toContain('legacy-cpi-tutorial');
    });

    it('semanticSearch expands old<->new names before embedding', async () => {
      const seenQueries = [];
      setSemanticEmbed(async (inputs) => {
        seenQueries.push(...inputs);
        return inputs.map(() => unitVec(0));
      });
      setNamingJobEmbed(async (inputs) => inputs.map(() => unitVec(0)));
      await runNamingEmbeddingBackfill('sem-expand');

      await semanticSearch({
        query: 'SAP Integration Suite',
        corpus: 'naming',
        settings: { embeddingModel: 'text-embedding-3-small', embeddingTopK: 5, embeddingMinScore: 0.25 },
      });
      expect(seenQueries[0]).toContain('SAP Integration Suite');
      expect(seenQueries[0]).toContain('SAP Cloud Platform Integration Suite');
    });
  });

  // ── 4. lookupNamingTerms semantic vector fallback + visibility boundary ──
  describe('lookupNamingTerms semantic vector fallback', () => {
    it('matches conceptual queries via cosine similarity while strictly enforcing public vs author boundary', async () => {
      // Integration Suite -> dim 0, Alert Notification -> dim 1
      setNamingJobEmbed(async (inputs) =>
        inputs.map((t) => (t.includes('alert notification') ? unitVec(1) : unitVec(0))),
      );
      await runNamingEmbeddingBackfill('vec-fallback');

      // Conceptual query with zero lexical overlap -> embed to dim 1 (Alert Notification)
      _setTestNamingEmbedClient(async () => [unitVec(1)]);

      const publicHits = await lookupNamingTerms({
        query: 'push operational pager warnings',
        limit: 5,
        audience: 'public',
      });
      expect(publicHits.length).toBeGreaterThanOrEqual(1);
      expect(publicHits[0].canonicalName).toBe('SAP alert notification service on SAP platform');
      expect(publicHits[0].matchReason).toBe('SEMANTIC_MATCH');
      expect(publicHits[0]).not.toHaveProperty('usageGuidance');
      expect(publicHits[0]).not.toHaveProperty('usageNotes');
      expect(publicHits[0]).not.toHaveProperty('incorrectTermsRaw');
      expect(publicHits[0]).not.toHaveProperty('brandUrl');

      const authorHits = await lookupNamingTerms({
        query: 'push operational pager warnings',
        limit: 5,
        audience: 'author',
      });
      expect(authorHits[0].canonicalName).toBe('SAP alert notification service on SAP platform');
      expect(authorHits[0].matchReason).toBe('SEMANTIC_MATCH');
      expect(authorHits[0].usageGuidance).toContain('lowercase');
      expect(authorHits[0].brandUrl).toContain('brand.sap.com');
    });

    it('fails open when embedding client throws', async () => {
      _setTestNamingEmbedClient(async () => {
        throw new Error('AI Core unavailable');
      });
      const hits = await lookupNamingTerms({ query: 'completely unknown xyzzy', audience: 'public' });
      expect(hits).toEqual([]);
    });
  });

  // ── 5. Joule lookupSapTerm tool & A2A sap-terminology skill ──────────────
  describe('Joule lookupSapTerm tool & A2A skill', () => {
    it('registers lookupSapTerm on learner & admin contexts and omits it on devtoberfest/advocates/puzzle', () => {
      const learnerNames = buildToolRegistry({ settings: {} }).map((t) => t.function.name);
      expect(learnerNames).toContain('lookupSapTerm');

      const adminNames = buildToolRegistry({ settings: {}, pageContext: { kind: 'admin' }, isAdmin: true }).map((t) => t.function.name);
      expect(adminNames).toContain('lookupSapTerm');

      for (const kind of ['devtoberfest', 'advocates', 'puzzle']) {
        const names = buildToolRegistry({ settings: {}, pageContext: { kind } }).map((t) => t.function.name);
        expect(names).not.toContain('lookupSapTerm');
      }
    });

    it('wires lookupSapTerm guidance into buildSystemPromptLines and live buildSystemPrompt', async () => {
      expect(buildSystemPromptLines({ settings: {} }).join('\n')).toContain('lookupSapTerm');

      const learnerPrompt = await buildSystemPrompt({ kind: 'generic' }, null, {});
      expect(learnerPrompt).toContain('lookupSapTerm');

      const dtfPrompt = await buildSystemPrompt({ kind: 'devtoberfest' }, null, {});
      expect(dtfPrompt).not.toContain('lookupSapTerm');
    });

    it('dispatches lookupSapTerm with public-safe projection in both old->new and new->old directions', async () => {
      const byOld = await dispatchTool('lookupSapTerm', { query: 'SAP Cloud Platform Integration Suite' });
      expect(byOld.terms).toHaveLength(1);
      expect(byOld.terms[0].canonicalName).toBe('SAP Integration Suite');
      expect(byOld.terms[0].formerlyKnownAs).toContain('SAP Cloud Platform Integration Suite');
      expect(byOld.terms[0]).not.toHaveProperty('usageGuidance');
      expect(byOld.terms[0]).not.toHaveProperty('brandUrl');

      const byNew = await dispatchTool('lookupSapTerm', { query: 'SAP Integration Suite' });
      expect(byNew.terms[0].canonicalName).toBe('SAP Integration Suite');
      expect(byNew.terms[0].formerlyKnownAs).toContain('SAP Cloud Platform Integration Suite');
    });

    it('maps A2A sap-terminology skill to lookupSapTerm', () => {
      expect(SKILL_TOOL_MAP['sap-terminology']).toEqual({ tool: 'lookupSapTerm', arg: 'query' });
    });
  });
});
