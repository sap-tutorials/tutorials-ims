import { describe, it, expect, vi, beforeEach } from 'vitest';

const { run } = vi.hoisted(() => ({ run: vi.fn(async () => []) }));
vi.mock('@sap/cds', () => ({ default: { log: () => ({}), db: { options: { kind: 'hana' }, run } } }));
vi.mock('../../srv/lib/embedding-client.js', () => ({ embed: vi.fn(async () => [new Float32Array([1, 0])]) }));

import { findRelevantSteps } from '../../srv/lib/embedding-query.js';

describe('HANA RAG prerelease authorization', () => {
  beforeEach(() => run.mockClear());
  const settings = { embeddingModel: 'test-model', embeddingTopK: 1, embeddingMinScore: 0 };

  it('applies the visibility predicate in SQL before top-K ranking for ordinary callers', async () => {
    await findRelevantSteps({ query: 'steps', settings, user: { is: () => false } });
    const [sql, bindings] = run.mock.calls[0];
    expect(sql).toContain('SELECT TOP 1');
    expect(sql).toContain('t."VISIBILITY" IS NULL OR t."VISIBILITY" <> \'ROLE_GATED\'');
    expect(sql.indexOf('t."VISIBILITY"')).toBeLessThan(sql.indexOf('ORDER BY'));
    expect(bindings).toEqual(['[1,0]', 'test-model']);
  });

  it('allows the existing prerelease role while still excluding inactive tutorials', async () => {
    await findRelevantSteps({ query: 'steps', settings, user: { is: role => role === 'Tutorial.PreRelease' } });
    const [sql] = run.mock.calls[0];
    expect(sql).not.toContain('ROLE_GATED');
    expect(sql).toContain('NOT IN (\'INACTIVE\', \'DELETED\')');
  });
});
