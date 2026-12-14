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
import { _resetForTest as resetSearchService } from '../../srv/search-service.js';
import { _resetCacheForTests as resetSearchSettings } from '../../srv/lib/runtime-config/search-settings.js';
import { acquireLock, releaseLock } from '../../srv/jobs/job-lock.js';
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
      ContentCurrent,
      ChatSettings,
      JobLocks,
    } = cds.entities('com.sap.developers.ims');

    await DELETE.from(NamingTermMappings);
    await DELETE.from(NamingEntries);
    await DELETE.from(NamingImportRuns);
    await DELETE.from(Tutorials).where({ ID: { in: ['tid-3446-old', 'tid-3446-new'] } });
    await DELETE.from(ContentCurrent).where({ slug: { in: ['legacy-cpi-tutorial', 'modern-is-tutorial'] } });
    await DELETE.from(ChatSettings);
    await DELETE.from(JobLocks).where({ jobName: 'naming-embedding-backfill' });
    invalidateNamingBundleCache();
    resetNamingJob();
    resetSearchService();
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
    resetSearchService();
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

    it('decodes Buffer-shaped formerlyKnownAs (HANA LOB resilience)', () => {
      const text = buildNamingEmbeddingText({
        canonicalName: 'SAP Integration Suite',
        formerlyKnownAs: Buffer.from(JSON.stringify(['SAP Cloud Platform Integration Suite']), 'utf8'),
        definition: 'Connects systems.',
      });
      expect(text).toContain('Formerly known as: SAP Cloud Platform Integration Suite');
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
      expect(updateCall.sql).toContain('CAST(? AS NVARCHAR(5000))');
      expect(updateCall.sql).toContain("'DOCUMENT'");
      expect(updateCall.sql).toContain("'text-embedding-3-small.1'");
      expect(updateCall.sql).toContain('TUTORIALS_AICORE');
      expect(updateCall.params.some((p) => String(p).includes('Formerly known as: SAP Cloud Platform Integration Suite'))).toBe(true);

      const selectCall = calls.find((c) => c.sql.includes('SELECT TOP'));
      expect(selectCall.sql).toContain('TO_NVARCHAR(SUBSTRING("FORMERLYKNOWNAS", 1, 4000))');
    });

    it('paginates force:true runs cleanly using afterId keyset cursor and accurate remaining count', async () => {
      setNamingJobEmbed(async (inputs) => inputs.map(() => unitVec(0)));
      // Initial non-forced seed embeds both rows
      const initial = await runNamingEmbeddingBackfill('init-seed');
      expect(initial).toMatchObject({ embedded: 2, remaining: 0, nextAfterId: null });

      // Forced page 1 (batchLimit=1 across 2 rows) -> remaining: 1, nextAfterId set
      const page1 = await runNamingEmbeddingBackfill('force-p1', { force: true, batchLimit: 1 });
      expect(page1.embedded).toBe(1);
      expect(page1.remaining).toBe(1);
      expect(typeof page1.nextAfterId).toBe('string');

      // Forced page 2 via AdminService with afterId -> embeds second row, remaining: 0, nextAfterId: null
      const { status, data: page2 } = await POST(
        '/admin/seedNamingEmbeddings',
        { batchLimit: 1, force: true, afterId: page1.nextAfterId },
        ADMIN_AUTH,
      );
      expect(status).toBe(200);
      expect(page2).toMatchObject({ processed: 1, embedded: 1, remaining: 0, nextAfterId: null });
    });

    it('rejects AdminService.seedNamingEmbeddings with 409 when backfill lock is already held', async () => {
      const held = await acquireLock('naming-embedding-backfill', 'other-worker', 60_000);
      expect(held).toBe(true);
      try {
        await expect(
          POST('/admin/seedNamingEmbeddings', { batchLimit: 10 }, ADMIN_AUTH),
        ).rejects.toMatchObject({ response: { status: 409 } });
      } finally {
        await releaseLock('naming-embedding-backfill', 'other-worker');
      }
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

    it('SearchService.SearchableItems, getFacets, MCP search_tutorials & Joule searchTutorials all find BOTH old-name and new-name tutorials', async () => {
      const { Tutorials, ContentCurrent } = cds.entities('com.sap.developers.ims');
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
      await INSERT.into(ContentCurrent).entries([
        { slug: 'legacy-cpi-tutorial' },
        { slug: 'modern-is-tutorial' },
      ]);

      // 1) OData SearchableItems — OLD name -> finds BOTH
      const oldRes = await GET(`/search/SearchableItems?$search=${encodeURIComponent('SAP Cloud Platform Integration Suite')}`);
      expect(oldRes.status).toBe(200);
      const oldSlugs = (oldRes.data?.value || []).map((r) => r.slug);
      expect(oldSlugs).toContain('legacy-cpi-tutorial');
      expect(oldSlugs).toContain('modern-is-tutorial');

      // 2) OData SearchableItems — NEW name -> finds BOTH
      const newRes = await GET(`/search/SearchableItems?$search=${encodeURIComponent('SAP Integration Suite')}`);
      expect(newRes.status).toBe(200);
      const newSlugs = (newRes.data?.value || []).map((r) => r.slug);
      expect(newSlugs).toContain('modern-is-tutorial');
      expect(newSlugs).toContain('legacy-cpi-tutorial');

      // 3) getFacets — counts stay in lock-step with SearchableItems in both directions
      const oldFacets = await GET(`/search/getFacets(search='${encodeURIComponent('SAP Cloud Platform Integration Suite')}')`);
      expect(oldFacets.status).toBe(200);
      expect(oldFacets.data.totalCount).toBe(2);

      const newFacets = await GET(`/search/getFacets(search='${encodeURIComponent('SAP Integration Suite')}')`);
      expect(newFacets.status).toBe(200);
      expect(newFacets.data.totalCount).toBe(2);

      // 4) MCP search_tutorials — finds BOTH in both directions
      const mcpOld = await GET(`/search/search_tutorials(query='${encodeURIComponent('SAP Cloud Platform Integration Suite')}')`);
      expect(mcpOld.status).toBe(200);
      expect((mcpOld.data?.value || []).map((r) => r.slug).sort()).toEqual(['legacy-cpi-tutorial', 'modern-is-tutorial']);

      const mcpNew = await GET(`/search/search_tutorials(query='${encodeURIComponent('SAP Integration Suite')}')`);
      expect(mcpNew.status).toBe(200);
      expect((mcpNew.data?.value || []).map((r) => r.slug).sort()).toEqual(['legacy-cpi-tutorial', 'modern-is-tutorial']);

      // 5) Joule dispatchTool('searchTutorials', ...) — finds BOTH in both directions
      const jouleOld = await dispatchTool('searchTutorials', { query: 'SAP Cloud Platform Integration Suite' }, null);
      expect(jouleOld.map((h) => h.slug).sort()).toEqual(['legacy-cpi-tutorial', 'modern-is-tutorial']);

      const jouleNew = await dispatchTool('searchTutorials', { query: 'SAP Integration Suite' }, null);
      expect(jouleNew.map((h) => h.slug).sort()).toEqual(['legacy-cpi-tutorial', 'modern-is-tutorial']);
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
        includeVectorFallback: true,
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
        includeVectorFallback: true,
      });
      expect(authorHits[0].canonicalName).toBe('SAP alert notification service on SAP platform');
      expect(authorHits[0].matchReason).toBe('SEMANTIC_MATCH');
      expect(authorHits[0].usageGuidance).toContain('lowercase');
      expect(authorHits[0].brandUrl).toContain('brand.sap.com');
    });

    it('never calls embed() on anonymous lookup_sap_term when semanticSearchEnabled is off or when lexical already matches', async () => {
      setNamingJobEmbed(async (inputs) => inputs.map(() => unitVec(1)));
      await runNamingEmbeddingBackfill('gate-seed');

      let embedCalls = 0;
      _setTestNamingEmbedClient(async () => {
        embedCalls++;
        return [unitVec(1)];
      });

      // 1) Flag OFF: conceptual miss must NOT call embed()
      const offRes = await GET(`/search/lookup_sap_term(query='${encodeURIComponent('push operational pager warnings')}')`);
      expect(offRes.status).toBe(200);
      expect(offRes.data?.value || []).toEqual([]);
      expect(embedCalls).toBe(0);

      // 2) Turn semanticSearchEnabled ON
      const { ChatSettings } = cds.entities('com.sap.developers.ims');
      await INSERT.into(ChatSettings).entries({
        ID: '00000000-0000-0000-0000-00000000c8a7',
        semanticSearchEnabled: true,
      });
      resetSearchService();

      // 3) Lexical hit must STILL NOT call embed() (zero wasted AI Core calls)
      const lexRes = await GET(`/search/lookup_sap_term(query='${encodeURIComponent('SAP Integration Suite')}')`);
      expect(lexRes.status).toBe(200);
      expect(lexRes.data?.value?.[0]?.canonicalName).toBe('SAP Integration Suite');
      expect(embedCalls).toBe(0);

      // 4) Lexical miss with flag ON calls embed() and returns semantic hit (public-safe)
      const semRes = await GET(`/search/lookup_sap_term(query='${encodeURIComponent('push operational pager warnings')}')`);
      expect(semRes.status).toBe(200);
      expect(semRes.data?.value?.length).toBeGreaterThanOrEqual(1);
      expect(semRes.data.value[0].matchReason).toBe('SEMANTIC_MATCH');
      expect(semRes.data.value[0]).not.toHaveProperty('usageGuidance');
      expect(embedCalls).toBe(1);

      // 5) Exhaust per-IP semantic budget (rateLimitMax=1): second conceptual miss
      //    skips vector fallback without calling embed()
      const { SearchSettings } = cds.entities('com.sap.developers.ims');
      await DELETE.from(SearchSettings);
      await INSERT.into(SearchSettings).entries({
        ID: cds.utils.uuid(),
        rateLimitMax: 1,
        rateLimitWindowMs: 60000,
      });
      resetSearchSettings();
      resetSearchService();

      const firstBudgeted = await GET(`/search/lookup_sap_term(query='${encodeURIComponent('push operational pager warnings')}')`);
      expect(firstBudgeted.data?.value?.length).toBeGreaterThanOrEqual(1);
      expect(embedCalls).toBe(2);

      const secondRateLimited = await GET(`/search/lookup_sap_term(query='${encodeURIComponent('push operational pager warnings')}')`);
      expect(secondRateLimited.status).toBe(200);
      expect(secondRateLimited.data?.value || []).toEqual([]);
      expect(embedCalls).toBe(2); // did NOT burn another AI Core embed call
      await DELETE.from(SearchSettings);
      resetSearchSettings();
    });

    it('enforces public-only SQL projection and NCLOB TO_NVARCHAR cast on the HANA raw vector fallback path', async () => {
      _setTestNamingEmbedClient(async () => [unitVec(0)]);
      const origDb = cds.db;
      const seenSql = [];
      const fakeHanaDb = {
        kind: 'hana',
        run: vi.fn(async (arg, params) => {
          if (typeof arg === 'string') {
            seenSql.push({ sql: arg, params });
            return [
              {
                ID: 'hana-id-1',
                REQUESTID: '19758',
                SLUG: 'sap-integration-suite',
                CANONICALNAME: 'SAP Integration Suite',
                STATUS: 'Approved',
                NAMETYPE: 'Service',
                PRODUCTCATEGORY: 'Technology Platform',
                INDUSTRYLOB: 'Integration',
                RELATIONSHIPS: '["SAP BTP"]',
                DESCRIPTORS: 'suite',
                APPROVEDABBREVIATION: '',
                TRADEMARK: '',
                DEFINITION: 'Cloud integration suite.',
                FORMERLYKNOWNAS: '["SAP Cloud Platform Integration Suite"]',
                SHORTTOOLTIP: 'Integration suite',
                PUBLICDOCSURL: 'https://help.sap.com/is',
                SEM_SCORE: 0.91,
              },
            ];
          }
          // Lexical CDS QL queries return empty so step 4 (HANA vector fallback) fires
          return [];
        }),
      };
      cds.db = fakeHanaDb;
      try {
        const hits = await lookupNamingTerms({
          query: 'enterprise messaging middleware',
          audience: 'public',
          includeVectorFallback: true,
        });
        expect(hits).toHaveLength(1);
        expect(hits[0].canonicalName).toBe('SAP Integration Suite');
        expect(hits[0].formerlyKnownAs).toEqual(['SAP Cloud Platform Integration Suite']);
        expect(hits[0].matchReason).toBe('SEMANTIC_MATCH');
        expect(hits[0]).not.toHaveProperty('usageGuidance');
        expect(hits[0]).not.toHaveProperty('brandUrl');

        expect(seenSql).toHaveLength(1);
        expect(seenSql[0].sql).toContain('TO_NVARCHAR(SUBSTRING("FORMERLYKNOWNAS", 1, 4000))');
        expect(seenSql[0].sql).not.toContain('USAGEGUIDANCE');
        expect(seenSql[0].sql).not.toContain('BRANDURL');
        expect(seenSql[0].sql).not.toContain('INCORRECTTERMSRAW');
      } finally {
        cds.db = origDb;
      }
    });

    it('fails open when embedding client throws', async () => {
      _setTestNamingEmbedClient(async () => {
        throw new Error('AI Core unavailable');
      });
      const hits = await lookupNamingTerms({
        query: 'completely unknown xyzzy',
        audience: 'public',
        includeVectorFallback: true,
      });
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

    it('wires lookupSapTerm guidance into buildSystemPromptLines and live buildSystemPrompt (excluding devtoberfest/advocates/puzzle)', async () => {
      expect(buildSystemPromptLines({ settings: {} }).join('\n')).toContain('lookupSapTerm');

      for (const kind of ['devtoberfest', 'advocates', 'puzzle']) {
        expect(buildSystemPromptLines({ settings: {}, pageContext: { kind } }).join('\n')).not.toContain('lookupSapTerm');
      }

      const learnerPrompt = await buildSystemPrompt({ kind: 'generic' }, null, {});
      expect(learnerPrompt).toContain('lookupSapTerm');

      for (const kind of ['devtoberfest', 'advocates', 'puzzle']) {
        const prompt = await buildSystemPrompt({ kind }, null, {});
        expect(prompt).not.toContain('lookupSapTerm');
      }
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
