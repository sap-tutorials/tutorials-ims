// test/unit/author-challenge-preview.test.js
//
// Unit tests for AuthorService.generateChallengePreview (#2441):
//   - Authenticated Tutorial.Author can generate a preview challenge spec
//   - Supports mode ('mcq-and-text' | 'mcq-only' | 'text-only')
//   - Returns both public nodes and anti-leak referenceAnswers for author review
//   - Rejects empty/invalid stepBody with 400 and unauthenticated callers with 401/403

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import cds from '@sap/cds';
import { _setChallengeModelCallerForTest } from '../../srv/author-service.js';

const { test } = cds;
test.in(__dirname, '..', '..');
const { POST } = test('serve', 'all', '--in-memory');

const AUTHOR_AUTH = { auth: { username: 'author', password: 'author' } };

describe('AuthorService.generateChallengePreview (#2441)', () => {
  beforeEach(() => {
    _setChallengeModelCallerForTest(async () => ({
      toolCalls: [
        {
          arguments: JSON.stringify({
            nodes: [
              { type: 'heading', text: 'Step 3 Capstone Challenge' },
              { type: 'prose', text: 'Verify your CAP service authorization.' },
              {
                type: 'mcq',
                prompt: 'Which annotation restricts a service to authenticated users?',
                options: ['@requires', '@readonly', '@cds.persistence.exists', '@assert.unique'],
                answerIndex: 0,
              },
              {
                type: 'freeText',
                prompt: 'Why should credentials never be hardcoded in source files?',
                reference: 'Credentials should be bound via BTP service bindings or Destination Service.',
              },
            ],
          }),
        },
      ],
      modelName: 'gpt-6.1-terra-mock',
      promptTokens: 320,
      completionTokens: 140,
    }));
  });

  afterEach(() => {
    _setChallengeModelCallerForTest(null);
  });

  it('generates a challenge preview spec with public nodes and referenceAnswers for author review', async () => {
    const { status, data } = await POST(
      '/author/generateChallengePreview',
      {
        stepBody: '### Add authentication\nAnnotate your service with `@requires: \'authenticated-user\'`.',
        stepNumber: 3,
        slug: 'cap-auth-tutorial',
        mode: 'mcq-and-text',
      },
      AUTHOR_AUTH
    );

    expect(status).toBe(200);
    expect(data.modelName).toBe('gpt-6.1-terra-mock');
    expect(data.errorReason).toBeNull();
    expect(data.nodes.map((n) => n.type)).toEqual(['heading', 'prose', 'mcq', 'freeText']);
    expect(data.nodes[3]).not.toHaveProperty('reference');
    expect(data.referenceAnswers).toEqual([
      {
        nodeId: 'challenge-3-4',
        reference: 'Credentials should be bound via BTP service bindings or Destination Service.',
      },
    ]);
  });

  it('honors mode="mcq-only" by filtering out freeText nodes', async () => {
    const { status, data } = await POST(
      '/author/generateChallengePreview',
      {
        stepBody: '### Add authentication\nAnnotate your service with `@requires: \'authenticated-user\'`.',
        stepNumber: 2,
        slug: 'cap-auth-tutorial',
        mode: 'mcq-only',
      },
      AUTHOR_AUTH
    );

    expect(status).toBe(200);
    expect(data.nodes.map((n) => n.type)).toEqual(['heading', 'prose', 'mcq']);
    expect(data.referenceAnswers).toEqual([]);
  });

  it('rejects empty stepBody with 400', async () => {
    await expect(
      POST(
        '/author/generateChallengePreview',
        { stepBody: '   ', stepNumber: 1, slug: 'x', mode: 'mcq-and-text' },
        AUTHOR_AUTH
      )
    ).rejects.toMatchObject({
      response: { status: 400 },
    });
  });
});
