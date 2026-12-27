import { describe, it, expect, beforeAll, vi } from 'vitest';
import path from 'node:path';
const schemaPath = path.join(process.cwd(), 'db', 'schema.cds');

vi.mock('../../srv/lib/embedding-client.js', () => ({
  embed: vi.fn(async (texts) => texts.map(() => new Float32Array(1536).fill(0.01)))
}));

const cds = (await import('@sap/cds')).default;

describe('embedding-query', () => {
  beforeAll(async () => {
    await cds.deploy(schemaPath).to('sqlite::memory:');
  });

  it('filters to current embeddingModel', async () => {
    const { findRelevantSteps } = await import('../../srv/lib/embedding-query.js');
    const hits = await findRelevantSteps({
      query: 'how do I bind a HANA service',
      settings: { embeddingModel: 'text-embedding-3-small', embeddingTopK: 4, embeddingMinScore: 0.0 }
    });
    expect(Array.isArray(hits)).toBe(true);
    for (const h of hits) {
      expect(h).toHaveProperty('tutorialSlug');
      expect(h).toHaveProperty('stepNumber');
      expect(h).toHaveProperty('text');
      expect(h).toHaveProperty('score');
    }
  });

  it('returns [] when query is empty', async () => {
    const { findRelevantSteps } = await import('../../srv/lib/embedding-query.js');
    const hits = await findRelevantSteps({ query: '   ', settings: { embeddingModel: 'x', embeddingTopK: 4, embeddingMinScore: 0 } });
    expect(hits).toEqual([]);
  });

  it('excludes prerelease embeddings before top-K and preserves authorized access', async () => {
    const { Tutorials, TutorialEmbedding } = cds.entities('com.sap.developers.ims');
    await INSERT.into(Tutorials).entries([
      { ID: 'rag-public', slug: 'rag-public', title: 'Public', status: 'ACTIVE', visibility: 'LISTED' },
      { ID: 'rag-private', slug: 'rag-private', title: 'Secret', status: 'ACTIVE', visibility: 'ROLE_GATED' },
    ]);
    const vector = Buffer.from(new Float32Array(1536).fill(0.01).buffer);
    await INSERT.into(TutorialEmbedding).entries([
      { ID: 'rag-e-private', tutorial_ID: 'rag-private', stepNumber: 1, stepText: 'Secret step', embeddingModel: 'security-test', embedding: vector },
      { ID: 'rag-e-public', tutorial_ID: 'rag-public', stepNumber: 1, stepText: 'Public step', embeddingModel: 'security-test', embedding: vector },
    ]);
    // CAP's SQLite Vector mapping serializes buffers as JSON. Supply the BLOB
    // shape this retrieval implementation expects, while keeping its real
    // metadata and embedding WHERE queries (including authorization) intact.
    const originalRun = cds.db.run.bind(cds.db);
    const run = vi.spyOn(cds.db, 'run').mockImplementation(async (query, ...args) => {
      const result = await originalRun(query, ...args);
      return query.SELECT?.from?.ref?.[0] === TutorialEmbedding.name
        ? result.map(row => ({ ...row, embedding: vector })) : result;
    });
    try {
      const { findRelevantSteps } = await import('../../srv/lib/embedding-query.js');
      const settings = { embeddingModel: 'security-test', embeddingTopK: 1, embeddingMinScore: 0 };
      const publicHits = await findRelevantSteps({ query: 'steps', settings, user: new cds.User('anonymous') });
      expect(publicHits.map(h => h.tutorialSlug)).toEqual(['rag-public']);
      const authorized = await findRelevantSteps({ query: 'steps', settings: { ...settings, embeddingTopK: 4 },
        user: new cds.User({ id: 'author', roles: ['Tutorial.PreRelease'] }) });
      expect(authorized.map(h => h.tutorialSlug)).toContain('rag-private');
    } finally {
      run.mockRestore();
    }
  });
});
