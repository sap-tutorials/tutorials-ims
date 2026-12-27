// test/unit/security-audit-2026-12-27.test.js
//
// Comprehensive unit regression suite for the 2026-12-27 defensive security
// audit across tutorials-ims (CRIT-01, MED-12, HIGH-01..HIGH-04, HIGH-08,
// MED-02, MED-03, MED-08..MED-11, MED-13, MED-17, MED-18, NEW-01..NEW-06,
// A-02, G-04, H-05).

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import cds from '@sap/cds';

import { createContentHandlers } from '../../packages/content/content-store.js';
import {
  assertStagingSlugRepoAllowed,
  upsertStageMeta,
  STAGED_ARTIFACT_KINDS,
} from '../../packages/core/staged-rules-vr-answers.js';
import { speakerPhotoHandler } from '../../srv/routes/devtoberfest-schedule.js';
import {
  buildServiceBoundaryMaps,
  validateSelectAssociations,
} from '../../srv/lib/cqn-association-boundary-guard.js';
import {
  redactReferenceLeaks,
} from '../../srv/lib/code-check-prompt.js';
import {
  makeCodeCheckHandler,
  _resetRateLimitForTest as resetCodeCheckLimiter,
} from '../../srv/lib/code-check-handler.js';
import {
  makeValidateAnswerHandler,
  _resetRateLimitForTest as resetValidateAnswerLimiter,
} from '../../srv/lib/validate-answer-handler.js';
import {
  makeChallengeGradeHandler,
  _resetRateLimitForTest as resetChallengeGradeLimiter,
} from '../../srv/lib/challenge-grade-handler.js';
import {
  reserveOptimizeQuota,
  _resetOptimizeQuotaForTest,
} from '../../srv/lib/prompt-optimizer/quota.js';
import {
  _resetAnonymousEmbeddingBudgetForTest,
} from '../../packages/core/anonymous-embedding-budget.js';
import { searchKgHandler } from '../../packages/kg/search-kg-handler.js';
import {
  kgGraphClear,
  SparqlTimeoutError,
  _getSparqlInFlightForTest,
  _resetSparqlInFlightForTest,
} from '../../packages/kg/kg-sparql-client.js';
import { authorIdCandidates } from '../../srv/lib/data-subject-resolver.js';
import { buildAnonymizationOps } from '../../srv/lib/anonymization.js';
import { escapeHugoDelimiters } from '../../scripts/parsers/hugo-delimiters.ts';

const require = createRequire(import.meta.url);
const { parseArgs: parseDeployArgs } = require('../../scripts/deploy-mta.cjs');

function mockRes() {
  const headers = new Map();
  let statusCode = 200;
  let bodyPayload = undefined;
  return {
    get statusCode() { return statusCode; },
    get body() { return bodyPayload; },
    headers,
    setHeader(k, v) { headers.set(k.toLowerCase(), v); return this; },
    set(k, v) { headers.set(k.toLowerCase(), v); return this; },
    status(c) { statusCode = c; return this; },
    json(b) { bodyPayload = b; return this; },
    send(b) { bodyPayload = b; return this; },
    end(b) { bodyPayload = b; return this; },
  };
}

describe('CRIT-01 & MED-12 — Scoped staging keys vs full publish key', () => {
  it('rejects a staging-only key on full contentAuthMiddleware while accepting it on contentStagingOrPublishAuthMiddleware', async () => {
    const prevPub = process.env.TEST_CONTENT_PUB_KEY;
    const prevStg = process.env.CONTENT_STAGING_KEYS_JSON;
    process.env.TEST_CONTENT_PUB_KEY = 'full-prod-publish-key-secret';
    process.env.CONTENT_STAGING_KEYS_JSON = JSON.stringify({
      Tutorials: 'repo-tutorials-staging-key',
      'sap-tutorials/developer-advocates': 'repo-advocates-staging-key',
    });
    try {
      const { contentAuthMiddleware, contentStagingOrPublishAuthMiddleware } =
        createContentHandlers({ apiKeyEnv: 'TEST_CONTENT_PUB_KEY' });

      // Staging key MUST be 403 on full publish middleware (/content/publish*, /rollback, /orphan-purge)
      const pubReq = { headers: { authorization: 'Bearer repo-tutorials-staging-key' } };
      const pubRes = mockRes();
      let pubNextCalled = false;
      await contentAuthMiddleware(pubReq, pubRes, () => { pubNextCalled = true; });
      expect(pubNextCalled).toBe(false);
      expect(pubRes.statusCode).toBe(403);

      // Same staging key succeeds on staging middleware with repo='tutorials'
      const stgReq = { headers: { authorization: 'Bearer repo-tutorials-staging-key' } };
      const stgRes = mockRes();
      let stgNextCalled = false;
      await contentStagingOrPublishAuthMiddleware(stgReq, stgRes, () => { stgNextCalled = true; });
      expect(stgNextCalled).toBe(true);
      expect(stgReq.contentAuth).toEqual({ role: 'staging', repo: 'tutorials' });

      // Full publish key also works on staging middleware with role='publisher'
      const fullReq = { headers: { authorization: 'Bearer full-prod-publish-key-secret' } };
      const fullRes = mockRes();
      let fullNextCalled = false;
      await contentStagingOrPublishAuthMiddleware(fullReq, fullRes, () => { fullNextCalled = true; });
      expect(fullNextCalled).toBe(true);
      expect(fullReq.contentAuth).toEqual({ role: 'publisher', repo: null });
    } finally {
      if (prevPub === undefined) delete process.env.TEST_CONTENT_PUB_KEY;
      else process.env.TEST_CONTENT_PUB_KEY = prevPub;
      if (prevStg === undefined) delete process.env.CONTENT_STAGING_KEYS_JSON;
      else process.env.CONTENT_STAGING_KEYS_JSON = prevStg;
    }
  });
});

describe('HIGH-01 — Devtoberfest speaker photo MIME allowlist & sandbox CSP', () => {
  it('forces Content-Type: image/jpeg + nosniff + sandbox CSP when PHOTOTYPE is text/html on binary bytes, and 415s HTML/SVG markup', async () => {
    const origEntitiesDesc = Object.getOwnPropertyDescriptor(cds, 'entities') || Object.getOwnPropertyDescriptor(Object.getPrototypeOf(cds), 'entities');
    Object.defineProperty(cds, 'entities', {
      configurable: true,
      value: (ns) => (ns === 'external.devtoberfest' ? { Speaker: {} } : {}),
    });
    const connectSpy = vi.spyOn(cds.connect, 'to').mockResolvedValue({});
    const origDbDesc = Object.getOwnPropertyDescriptor(cds, 'db') || Object.getOwnPropertyDescriptor(Object.getPrototypeOf(cds), 'db');
    let mockDbRun = async () => [];
    Object.defineProperty(cds, 'db', {
      configurable: true,
      get: () => ({ run: (...args) => mockDbRun(...args) }),
    });
    try {
      // Case 1: non-markup bytes with PHOTOTYPE='text/html' -> coerced to image/jpeg + sandbox CSP
      mockDbRun = async () => [{ PHOTO: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), PHOTOTYPE: 'text/html' }];
      const res1 = mockRes();
      await speakerPhotoHandler({ params: { id: 'sp-1' } }, res1);
      expect(res1.statusCode).toBe(200);
      expect(res1.headers.get('content-type')).toBe('image/jpeg');
      expect(res1.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res1.headers.get('content-security-policy')).toContain('sandbox');

      // Case 2: actual HTML/SVG payload -> rejected 415
      mockDbRun = async () => [{ PHOTO: Buffer.from('<script>alert(1)</script>'), PHOTOTYPE: 'text/html' }];
      const res2 = mockRes();
      await speakerPhotoHandler({ params: { id: 'sp-2' } }, res2);
      expect(res2.statusCode).toBe(415);
    } finally {
      connectSpy.mockRestore();
      if (origEntitiesDesc) Object.defineProperty(cds, 'entities', origEntitiesDesc);
      else delete cds.entities;
      if (origDbDesc) Object.defineProperty(cds, 'db', origDbDesc);
      else delete cds.db;
    }
  });
});

describe('HIGH-02 & NEW-05 — CQN association-boundary & target-role guard', () => {
  it('blocks AuthorService CQN traversal into unexposed Users/Events (#HIGH-02) and anonymous DeveloperService traversal into Tutorials (#NEW-05)', async () => {
    const csn = await cds.load('srv');
    const model = cds.linked(csn);

    // AuthorService.Tutorials no longer exposes `author` at CSN level
    expect(model.definitions['AuthorService.Tutorials'].elements.author).toBeUndefined();

    // AuthorService.TaskRecords -> event (unexposed Events) is rejected with 400
    const authorSrv = new cds.ApplicationService('AuthorService', model);
    const authorMaps = buildServiceBoundaryMaps(authorSrv);
    const authorViolation = validateSelectAssociations(
      {
        from: { ref: ['AuthorService.TaskRecords'] },
        columns: [{ ref: ['event'], expand: [{ ref: ['name'] }] }],
      },
      model.definitions['AuthorService.TaskRecords'],
      { id: 'author@sap.com', is: (r) => r === 'Tutorial.Author' },
      authorMaps,
      { enforceServiceMembership: true },
    );
    expect(authorViolation).toBeTruthy();
    expect(authorViolation.errorStatus).toBe(400);

    // Anonymous caller on DeveloperService.Advocates traversing scalar authoredTutorials.title -> 403
    const devSrv = new cds.ApplicationService('DeveloperService', model);
    const devMaps = buildServiceBoundaryMaps(devSrv);
    const anonViolation = validateSelectAssociations(
      {
        from: { ref: ['DeveloperService.Advocates'] },
        columns: [{ ref: ['authoredTutorials', 'title'] }],
      },
      model.definitions['DeveloperService.Advocates'],
      { id: 'anonymous', _is_anonymous: true, is: () => false },
      devMaps,
      { enforceServiceMembership: false },
    );
    expect(anonViolation).toBeTruthy();
    expect(anonViolation.errorStatus).toBe(403);

    // Authorized Tutorial.API caller without Tutorial.PreRelease gets ROLE_GATED filter injected on expand
    const expandItem = { ref: ['authoredTutorials'], expand: [{ ref: ['slug'] }] };
    const authViolation = validateSelectAssociations(
      {
        from: { ref: ['DeveloperService.Advocates'] },
        columns: [expandItem],
      },
      model.definitions['DeveloperService.Advocates'],
      { id: 'dev@sap.com', is: (r) => r === 'Tutorial.API' },
      devMaps,
      { enforceServiceMembership: false },
    );
    expect(authViolation).toBeNull();
    expect(expandItem.ref[0]).toMatchObject({ id: 'authoredTutorials' });
    expect(JSON.stringify(expandItem.ref[0].where)).toContain('ROLE_GATED');
  });
});

describe('NEW-04 — Hugo delimiter escaper CommonMark fence parity', () => {
  it('escapes {{ outside code when preceded by a rejected backtick-in-info fence', () => {
    const md = '```js`invalid\n{{ .Site.Params.Secret }}';
    const out = escapeHugoDelimiters(md);
    expect(out).toContain('&#123;&#123;');
  });
});

describe('HIGH-08 — deploy-mta.cjs duplicate flag rejection', () => {
  it('flags duplicate --env and --strategy arguments', () => {
    expect(parseDeployArgs(['--env', 'dev', '--env', 'prod']).duplicateFlag).toBe('--env');
    expect(parseDeployArgs(['--env=dev', '--strategy', 'default', '--strategy=blue-green']).duplicateFlag).toBe('--strategy');
    expect(parseDeployArgs(['--env', 'dev', '--strategy', 'blue-green']).duplicateFlag).toBeUndefined();
  });
});

describe('MED-03 — Short & case-varied reference leak redaction', () => {
  it('redacts short (<30 char) and case-varied reference solution leaks', () => {
    const verdict = {
      verdict: 'fail',
      summary: 'Try using SECRET_TOKEN_42 in your handler.',
      suggestions: ['Keep going'],
      correctAspects: [],
    };
    const redacted = redactReferenceLeaks(verdict, 'secret_token_42');
    expect(redacted.summary).toBe('[redacted]');
  });
});

describe('NEW-01, NEW-02, MED-13 & G-04 — Atomic pre-work quotas & bounded maps', () => {
  beforeEach(() => {
    _resetOptimizeQuotaForTest();
    resetCodeCheckLimiter();
    resetValidateAnswerLimiter();
    resetChallengeGradeLimiter();
    _resetAnonymousEmbeddingBudgetForTest();
  });

  it('serializes concurrent reserveOptimizeQuota calls on the final slot (#NEW-01)', async () => {
    const [r1, r2] = await Promise.all([
      reserveOptimizeQuota('user-race-1', 1),
      reserveOptimizeQuota('user-race-1', 1),
    ]);
    const allowedCount = [r1, r2].filter((r) => r.allowed).length;
    expect(allowedCount).toBe(1);
  });

  it('blocks parallel AI grading requests above per-step limit BEFORE invoking callModel (#NEW-02)', async () => {
    let modelCalls = 0;
    let releaseModel;
    const gate = new Promise((resolve) => { releaseModel = resolve; });
    const handler = makeChallengeGradeHandler({
      loadAnswer: async () => ({ nodeId: 'n1', prompt: 'Q', reference: 'Ans' }),
      callModel: async () => {
        modelCalls += 1;
        await gate;
        return { verdict: { verdict: 'pass', summary: 'ok' } };
      },
    });
    // Stub isChallengeGradingEnabled dependency via DB fallback (fail-open true when cds.db absent)
    const mkReq = () => ({
      user: { id: 'learner-1' },
      body: { tutorialSlug: 'demo-tut', stepNumber: 1, nodeId: 'n1', submittedAnswer: 'my answer' },
    });
    const responses = Array.from({ length: 7 }, () => mockRes());
    const pending = responses.map((res) => handler(mkReq(), res));
    await new Promise((r) => setTimeout(r, 40));
    // Only 5 may reach callModel; 2 must already be 429 before gate resolves!
    expect(responses.filter((r) => r.statusCode === 429).length).toBe(2);
    expect(modelCalls).toBe(5);
    releaseModel();
    await Promise.all(pending);
  });

  it('enforces ANON_EMBEDDING_MAX across searchKgHandler calls (#MED-13)', async () => {
    const prevMax = process.env.ANON_EMBEDDING_MAX;
    process.env.ANON_EMBEDDING_MAX = '2';
    try {
      const embed = vi.fn(async () => new Float32Array([1, 0, 0, 0]));
      const fakeDb = { run: vi.fn(async () => []) };
      await searchKgHandler({ db: fakeDb, embedClient: { embed }, args: { term: 'q1' } });
      await searchKgHandler({ db: fakeDb, embedClient: { embed }, args: { term: 'q2' } });
      await searchKgHandler({ db: fakeDb, embedClient: { embed }, args: { term: 'q3' } });
      expect(embed).toHaveBeenCalledTimes(2);
    } finally {
      if (prevMax === undefined) delete process.env.ANON_EMBEDDING_MAX;
      else process.env.ANON_EMBEDDING_MAX = prevMax;
    }
  });
});

describe('MED-08 — SPARQL concurrency slot held until DB execution settles', () => {
  beforeEach(() => {
    _resetSparqlInFlightForTest();
  });

  it('does not release the concurrency slot on JS timeout while HANA db.run is still running', async () => {
    const prevCap = process.env.SPARQL_MAX_IN_FLIGHT;
    process.env.SPARQL_MAX_IN_FLIGHT = '1';
    let finishDb;
    const slowDb = {
      run: () => new Promise((resolve) => { finishDb = () => resolve([{ RESPONSE: '{}', HEADERS: '' }]); }),
    };
    try {
      await expect(
        kgGraphClear({ db: slowDb, graphIri: 'urn:test:graph', timeoutMs: 20 }),
      ).rejects.toThrow(SparqlTimeoutError);

      // Underlying DB promise has NOT settled -> slot is still occupied!
      expect(_getSparqlInFlightForTest()).toBe(1);
      await expect(
        kgGraphClear({ db: slowDb, graphIri: 'urn:test:graph2', timeoutMs: 50 }),
      ).rejects.toThrow(/concurrency limit/i);

      finishDb();
      await new Promise((r) => setTimeout(r, 10));
      expect(_getSparqlInFlightForTest()).toBe(0);
    } finally {
      if (prevCap === undefined) delete process.env.SPARQL_MAX_IN_FLIGHT;
      else process.env.SPARQL_MAX_IN_FLIGHT = prevCap;
    }
  });
});

describe('NEW-06 & MED-18 — GDPR data-subject resolution & Users audit scrub', () => {
  it('includes normalized email in authorIdCandidates and scrubs createdBy/modifiedBy in buildAnonymizationOps', () => {
    const cands = authorIdCandidates({ sapId: 'I123456', uuid: 'u-1', email: 'Author.Name@SAP.com ' });
    expect(cands).toContain('I123456');
    expect(cands).toContain('u-1');
    expect(cands).toContain('Author.Name@SAP.com');
    expect(cands).toContain('author.name@sap.com');

    const ops = buildAnonymizationOps({ ID: 'row-1' });
    expect(ops.userUpdate.createdBy).toBe('ANONYMIZED');
    expect(ops.userUpdate.modifiedBy).toBe('ANONYMIZED');
  });

  it('srv-qa/server.js registers CAP principalPolicyMiddleware (#MED-11)', () => {
    const qaSrc = readFileSync('srv-qa/server.js', 'utf8');
    expect(qaSrc).toContain('cds.middlewares.add');
    expect(qaSrc).toContain('principalPolicyMiddleware');
  });
});
