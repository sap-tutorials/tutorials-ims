// test/unit/code-check-handler.test.js
// Unit tests for the POST /api/codecheck handler factory.
// Uses the same mock-req/res pattern as build-my-progress.test.js.

import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import path from 'node:path';
import cds from '@sap/cds';
import { makeCodeCheckHandler, _resetRateLimitForTest } from '../../srv/lib/code-check-handler.js';

// Single in-memory SQLite DB shared across all tests in this file.
beforeAll(async () => {
  await cds.deploy(path.join(process.cwd(), 'db', 'schema.cds')).to('sqlite::memory:');
});

// ── Seed helpers ──────────────────────────────────────────────────────────────

async function seedBase() {
  const { CodeCheckSpecs, CodeCheckSubmissions, ChatSettings, Tutorials } =
    cds.entities('com.sap.developers.ims');

  await DELETE.from(CodeCheckSubmissions);
  await DELETE.from(CodeCheckSpecs);
  await DELETE.from(ChatSettings);
  await DELETE.from(Tutorials);

  await INSERT.into(ChatSettings).entries({
    ID: '00000000-0000-0000-0000-000000000001',
    enabled: true,
    codeCheckEnabled: true,
  });
  await INSERT.into(Tutorials).entries({
    ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    slug: 'sample',
    title: 'Sample Tutorial',
    status: 'ACTIVE',
  });
  await INSERT.into(CodeCheckSpecs).entries({
    tutorial_ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    stepNumber: 2,
    goal: 'Log something',
    language: 'javascript',
    referenceSolution: null,
    hasReference: false,
  });
}

beforeEach(async () => {
  _resetRateLimitForTest();
  await seedBase();
});

// ── Factories ─────────────────────────────────────────────────────────────────

function mockReq(opts = {}) {
  return {
    user: opts.user ?? { id: 'u1' },
    body: opts.body ?? {
      tutorialSlug: 'sample',
      stepNumber: 2,
      submittedCode: 'console.log(1)',
    },
  };
}

function mockRes() {
  const res = {
    statusCode: 200,
    headers: {},
    jsonBody: null,
    status(c) { this.statusCode = c; return this; },
    json(b)   { this.jsonBody = b; return this; },
    setHeader(k, v) { this.headers[k] = v; },
  };
  return res;
}

/** callModel stub that always returns a 'pass' verdict. */
function passModel() {
  return vi.fn().mockResolvedValue({
    verdict: { verdict: 'pass', summary: 'Looks good', correctAspects: ['correct'], suggestions: [] },
    promptTokens: 100,
    completionTokens: 50,
    modelName: 'mock-gpt',
  });
}

/** A loadStepText that always returns a non-empty string. */
const loadStepText = async () => 'STEP CONTENT';

// ─────────────────────────────────────────────────────────────────────────────
// Test 1: Body validation
// ─────────────────────────────────────────────────────────────────────────────

describe('body validation', () => {
  it('missing tutorialSlug → 400 invalid_body', async () => {
    const handler = makeCodeCheckHandler({ callModel: passModel(), loadStepText });
    const req = mockReq({ body: { stepNumber: 2, submittedCode: 'x' } });
    const res = mockRes();
    await handler(req, res);
    expect(res.statusCode).toBe(400);
    expect(res.jsonBody).toEqual({ error: 'invalid_body' });
  });

  it('missing submittedCode → 400 invalid_body', async () => {
    const handler = makeCodeCheckHandler({ callModel: passModel(), loadStepText });
    const req = mockReq({ body: { tutorialSlug: 'sample', stepNumber: 2 } });
    const res = mockRes();
    await handler(req, res);
    expect(res.statusCode).toBe(400);
    expect(res.jsonBody).toEqual({ error: 'invalid_body' });
  });

  it('submittedCode.length > 20000 bytes → 400 too_long', async () => {
    const handler = makeCodeCheckHandler({ callModel: passModel(), loadStepText });
    const req = mockReq({
      body: { tutorialSlug: 'sample', stepNumber: 2, submittedCode: 'x'.repeat(20_001) },
    });
    const res = mockRes();
    await handler(req, res);
    expect(res.statusCode).toBe(400);
    expect(res.jsonBody).toEqual({ error: 'too_long' });
  });

  it('stepNumber not a number → 400 invalid_body', async () => {
    const handler = makeCodeCheckHandler({ callModel: passModel(), loadStepText });
    const req = mockReq({
      body: { tutorialSlug: 'sample', stepNumber: '2', submittedCode: 'x' },
    });
    const res = mockRes();
    await handler(req, res);
    expect(res.statusCode).toBe(400);
    expect(res.jsonBody).toEqual({ error: 'invalid_body' });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test 2: Anonymous user → 401 (fires BEFORE body validation)
// ─────────────────────────────────────────────────────────────────────────────

describe('authentication guard', () => {
  it('anonymous user → 401', async () => {
    const handler = makeCodeCheckHandler({ callModel: passModel(), loadStepText });
    const req = mockReq({ user: { id: 'anonymous' } });
    const res = mockRes();
    await handler(req, res);
    expect(res.statusCode).toBe(401);
    expect(res.jsonBody.error).toBe('unauthenticated');
  });

  it('missing req.user → 401', async () => {
    const handler = makeCodeCheckHandler({ callModel: passModel(), loadStepText });
    const req = { body: { tutorialSlug: 'sample', stepNumber: 2, submittedCode: 'x' } };
    const res = mockRes();
    await handler(req, res);
    expect(res.statusCode).toBe(401);
    expect(res.jsonBody.error).toBe('unauthenticated');
  });

  it('401 fires before body is inspected (no tutorialSlug but still 401)', async () => {
    // Body has no tutorialSlug — but we expect 401, not 400, proving auth is checked first.
    const handler = makeCodeCheckHandler({ callModel: passModel(), loadStepText });
    const req = mockReq({ user: { id: 'anonymous' }, body: { stepNumber: 2, submittedCode: 'x' } });
    const res = mockRes();
    await handler(req, res);
    expect(res.statusCode).toBe(401);
  });

  // Regression guard (2026-06-23): the XSUAA `jwt-auth` middleware used in
  // DEV/PROD populates `cds.context.user` but never `req.user`. The mocked
  // basic-auth strategy used by `cds watch` and these unit tests sets both,
  // which silently hid the bug for months. This test simulates the production
  // shape — `req.user` absent, `cds.context.user` set — and asserts the
  // handler reads from the canonical CAP context.
  it('honors cds.context.user when req.user is absent (XSUAA prod shape)', async () => {
    const handler = makeCodeCheckHandler({ callModel: passModel(), loadStepText });
    const req = { body: { tutorialSlug: 'sample', stepNumber: 2, submittedCode: 'x' } };
    const res = mockRes();
    const prev = cds.context;
    try {
      cds.context = { user: new cds.User({ id: 'u1' }) };
      await handler(req, res);
    } finally {
      cds.context = prev;
    }
    expect(res.statusCode).toBe(200);
    expect(res.jsonBody.verdict).toBe('pass');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test 3: Happy path
// ─────────────────────────────────────────────────────────────────────────────

describe('happy path', () => {
  it('pass verdict → 200 + JSON body matches verdict shape', async () => {
    const callModel = passModel();
    const handler = makeCodeCheckHandler({ callModel, loadStepText });
    const req = mockReq();
    const res = mockRes();
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(res.jsonBody.verdict).toBe('pass');
    expect(res.jsonBody.summary).toBe('Looks good');
    expect(Array.isArray(res.jsonBody.correctAspects)).toBe(true);
    expect(Array.isArray(res.jsonBody.suggestions)).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test 4: Per-user rate limit (30 / hour)
// ─────────────────────────────────────────────────────────────────────────────

describe('per-user rate limit', () => {
  it('30 successful → 31st returns 429 with Retry-After header', async () => {
    // Use a different user to isolate from the per-step counter (which caps at 5).
    // We need 30 calls to the same user without hitting the per-step limit, so
    // spread them across different step numbers (step 1..30) — each step has its
    // own counter, but the per-user counter accumulates across all steps.
    const callModel = passModel();
    const handler = makeCodeCheckHandler({ callModel, loadStepText });

    // Seed CodeCheckSpecs for steps 1..30 so dispatchCheckCode doesn't bail early
    const { CodeCheckSpecs } = cds.entities('com.sap.developers.ims');
    for (let s = 1; s <= 30; s++) {
      if (s === 2) continue; // already seeded by seedBase()
      await INSERT.into(CodeCheckSpecs).entries({
        tutorial_ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        stepNumber: s,
        goal: `Step ${s}`,
        language: 'javascript',
        hasReference: false,
      });
    }

    // 30 successful calls across different steps (so per-step never caps)
    for (let i = 1; i <= 30; i++) {
      const req = mockReq({ body: { tutorialSlug: 'sample', stepNumber: i, submittedCode: 'x' } });
      const res = mockRes();
      await handler(req, res);
      expect(res.statusCode).toBe(200);
    }

    // 31st call — any step, user cap is reached
    const req = mockReq({ body: { tutorialSlug: 'sample', stepNumber: 1, submittedCode: 'x' } });
    const res = mockRes();
    await handler(req, res);
    expect(res.statusCode).toBe(429);
    expect(res.jsonBody).toMatchObject({ error: 'rate_limited' });
    expect(typeof res.jsonBody.retryAfter).toBe('number');
    expect(res.headers['Retry-After']).toBeDefined();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test 5: Per-step rate limit (5 / 5 min for same user+slug+step)
// ─────────────────────────────────────────────────────────────────────────────

describe('per-step rate limit', () => {
  it('5 calls for same (user, slug, step) → 6th returns 429', async () => {
    const callModel = passModel();
    const handler = makeCodeCheckHandler({ callModel, loadStepText });

    // Same (user, slug, step) 5 times — all succeed
    for (let i = 0; i < 5; i++) {
      const req = mockReq();
      const res = mockRes();
      await handler(req, res);
      expect(res.statusCode).toBe(200);
    }

    // 6th call with same step
    const req = mockReq();
    const res = mockRes();
    await handler(req, res);
    expect(res.statusCode).toBe(429);
    expect(res.jsonBody).toMatchObject({ error: 'rate_limited' });
    expect(res.headers['Retry-After']).toBeDefined();
  });

  it('different step numbers each have their own counter', async () => {
    const callModel = passModel();
    const handler = makeCodeCheckHandler({ callModel, loadStepText });

    // Exhaust step 2
    for (let i = 0; i < 5; i++) {
      const req = mockReq();
      const res = mockRes();
      await handler(req, res);
    }

    // Step 3 should still be allowed (need a spec row for it)
    const { CodeCheckSpecs } = cds.entities('com.sap.developers.ims');
    await INSERT.into(CodeCheckSpecs).entries({
      tutorial_ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      stepNumber: 3,
      goal: 'Another step',
      language: 'javascript',
      hasReference: false,
    });

    const req = mockReq({ body: { tutorialSlug: 'sample', stepNumber: 3, submittedCode: 'x' } });
    const res = mockRes();
    await handler(req, res);
    // Should get 200 (step 3 is fresh) or at worst 200 from dispatch
    // (dispatch may return spec_missing error verdict — that still yields 200 HTTP)
    expect(res.statusCode).toBe(200);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test 6: Upstream errors do NOT count toward rate cap
// ─────────────────────────────────────────────────────────────────────────────

describe('upstream errors are not rate-counted', () => {
  it('dispatch returning verdict:error / errorReason:upstream does not increment counter', async () => {
    // A callModel that always throws (upstream error)
    const failModel = vi.fn().mockRejectedValue(new Error('upstream timeout'));
    const handler = makeCodeCheckHandler({ callModel: failModel, loadStepText });

    // Fire 5 "calls" — all yield upstream errors, none should count
    for (let i = 0; i < 5; i++) {
      const req = mockReq();
      const res = mockRes();
      await handler(req, res);
      // These return 200 with verdict:'error' because the handler doesn't
      // distinguish outcome-error from success at the HTTP level for upstream
      expect(res.statusCode).toBe(200);
      expect(res.jsonBody.verdict).toBe('error');
      expect(res.jsonBody.errorReason).toBe('upstream');
    }

    // Now switch to a pass model — the step counter should STILL have capacity
    // since none of the upstream-error calls were recorded.
    const goodModel = passModel();
    const goodHandler = makeCodeCheckHandler({ callModel: goodModel, loadStepText });
    for (let i = 0; i < 5; i++) {
      const req = mockReq();
      const res = mockRes();
      await goodHandler(req, res);
      expect(res.statusCode).toBe(200);
      expect(res.jsonBody.verdict).toBe('pass');
    }

    // NOW the step limit should kick in (5 successful calls exhausted it)
    const req = mockReq();
    const res = mockRes();
    await goodHandler(req, res);
    expect(res.statusCode).toBe(429);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test 7: disabled flag → 503
// ─────────────────────────────────────────────────────────────────────────────

describe('disabled flag', () => {
  it('dispatch returns errorReason:disabled → handler returns 503', async () => {
    // Disable codeCheck in DB
    const { ChatSettings } = cds.entities('com.sap.developers.ims');
    await DELETE.from(ChatSettings);
    await INSERT.into(ChatSettings).entries({
      ID: '00000000-0000-0000-0000-000000000001',
      enabled: true,
      codeCheckEnabled: false,  // disabled
    });

    const handler = makeCodeCheckHandler({ callModel: passModel(), loadStepText });
    const req = mockReq();
    const res = mockRes();
    await handler(req, res);
    expect(res.statusCode).toBe(503);
    expect(res.jsonBody).toEqual({ error: 'disabled' });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test 8: Single-file upload + fail-closed BTP Malware Scanning gate (#3367)
// ─────────────────────────────────────────────────────────────────────────────

describe('single-file upload and malware-scanning gate (#3367)', () => {
  it('rejects file upload with 400 file_upload_not_allowed when CodeCheckSpecs has not opted in (#3367)', async () => {
    const callModel = passModel();
    const scanSubmission = vi.fn().mockResolvedValue({ status: 'clean' });
    const handler = makeCodeCheckHandler({ callModel, loadStepText, scanSubmission });

    const req = mockReq({
      body: {
        tutorialSlug: 'sample',
        stepNumber: 2,
        file: {
          fileName: 'index.js',
          contentBase64: Buffer.from('console.log(1);').toString('base64'),
        },
      },
    });
    const res = mockRes();
    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.jsonBody).toEqual({ error: 'file_upload_not_allowed' });
    expect(callModel).not.toHaveBeenCalled();
  });

  it('valid Base64 UTF-8 file passes scan when allowFileUpload=true, preserves exact decoded text, and returns 200', async () => {
    const { CodeCheckSpecs } = cds.entities('com.sap.developers.ims');
    await UPDATE(CodeCheckSpecs)
      .set({ allowFileUpload: true })
      .where({ tutorial_ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', stepNumber: 2 });

    const callModel = passModel();
    const scanSubmission = vi.fn().mockResolvedValue({
      status: 'clean',
      scanSize: 22,
      sha256: 'abc',
    });
    const handler = makeCodeCheckHandler({ callModel, loadStepText, scanSubmission });

    // Include a UTF-8 BOM to verify byte-identity scan + BOM strip on decode
    const rawBytes = Buffer.from('\uFEFFconsole.log("hello");\n', 'utf8');
    const req = mockReq({
      body: {
        tutorialSlug: 'sample',
        stepNumber: 2,
        file: {
          fileName: 'index.js',
          contentBase64: rawBytes.toString('base64'),
        },
      },
    });
    const res = mockRes();
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.jsonBody.verdict).toBe('pass');
    expect(scanSubmission).toHaveBeenCalledTimes(1);
    const [scannedBuf, meta] = scanSubmission.mock.calls[0];
    expect(Buffer.compare(scannedBuf, rawBytes)).toBe(0);
    expect(meta).toEqual({ fileName: 'index.js', isFileUpload: true });

    const { CodeCheckSubmissions } = cds.entities('com.sap.developers.ims');
    const saved = await SELECT.one.from(CodeCheckSubmissions);
    expect(saved.submittedCode).toBe('console.log("hello");\n');
  });

  it('rejects payload supplying BOTH submittedCode and file → 400 invalid_body', async () => {
    const scanSubmission = vi.fn();
    const handler = makeCodeCheckHandler({ callModel: passModel(), loadStepText, scanSubmission });
    const req = mockReq({
      body: {
        tutorialSlug: 'sample',
        stepNumber: 2,
        submittedCode: 'console.log(1)',
        file: {
          fileName: 'index.js',
          contentBase64: Buffer.from('console.log(1)').toString('base64'),
        },
      },
    });
    const res = mockRes();
    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.jsonBody).toEqual({ error: 'invalid_body' });
    expect(scanSubmission).not.toHaveBeenCalled();
  });

  it('rejects credential/key filenames (.env, .pem, .key, id_rsa) → 400 invalid_file', async () => {
    const scanSubmission = vi.fn();
    const handler = makeCodeCheckHandler({ callModel: passModel(), loadStepText, scanSubmission });

    for (const badName of ['.env', '.env.local', 'server.pem', 'private.key', 'id_rsa']) {
      const req = mockReq({
        body: {
          tutorialSlug: 'sample',
          stepNumber: 2,
          file: {
            fileName: badName,
            contentBase64: Buffer.from('SECRET=1').toString('base64'),
          },
        },
      });
      const res = mockRes();
      await handler(req, res);
      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toEqual({ error: 'invalid_file' });
    }
    expect(scanSubmission).not.toHaveBeenCalled();
  });

  it('rejects binary / NUL-byte / invalid UTF-8 file payloads → 400 invalid_file', async () => {
    const scanSubmission = vi.fn();
    const handler = makeCodeCheckHandler({ callModel: passModel(), loadStepText, scanSubmission });

    const nulBuf = Buffer.from([0x63, 0x6f, 0x00, 0x64, 0x65]);
    const invalidUtf8Buf = Buffer.from([0xff, 0xfe, 0xfd]);

    for (const buf of [nulBuf, invalidUtf8Buf]) {
      const req = mockReq({
        body: {
          tutorialSlug: 'sample',
          stepNumber: 2,
          file: {
            fileName: 'binary.txt',
            contentBase64: buf.toString('base64'),
          },
        },
      });
      const res = mockRes();
      await handler(req, res);
      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toEqual({ error: 'invalid_file' });
    }
    expect(scanSubmission).not.toHaveBeenCalled();
  });

  it('rejects decoded file > 20,000 bytes → 400 too_long', async () => {
    const scanSubmission = vi.fn();
    const handler = makeCodeCheckHandler({ callModel: passModel(), loadStepText, scanSubmission });
    const req = mockReq({
      body: {
        tutorialSlug: 'sample',
        stepNumber: 2,
        file: {
          fileName: 'large.js',
          contentBase64: Buffer.alloc(20_001, 0x61).toString('base64'),
        },
      },
    });
    const res = mockRes();
    await handler(req, res);
    expect(res.statusCode).toBe(400);
    expect(res.jsonBody).toEqual({ error: 'too_long' });
    expect(scanSubmission).not.toHaveBeenCalled();
  });

  it('malware_detected → 422 without calling LLM, persisting submission, or charging rate limit', async () => {
    const callModel = passModel();
    const scanSubmission = vi.fn().mockResolvedValue({ status: 'malware_detected' });
    const handler = makeCodeCheckHandler({ callModel, loadStepText, scanSubmission });

    const req = mockReq({
      body: {
        tutorialSlug: 'sample',
        stepNumber: 2,
        file: {
          fileName: 'infected.js',
          contentBase64: Buffer.from('malicious()').toString('base64'),
        },
      },
    });
    const res = mockRes();
    await handler(req, res);

    expect(res.statusCode).toBe(422);
    expect(res.jsonBody).toEqual({ error: 'malware_detected' });
    expect(callModel).not.toHaveBeenCalled();

    const { CodeCheckSubmissions } = cds.entities('com.sap.developers.ims');
    const rows = await SELECT.from(CodeCheckSubmissions);
    expect(rows).toHaveLength(0);
  });

  it('encrypted_content → 422 and scan_unavailable → 503 fail-closed', async () => {
    const callModel = passModel();

    const encryptedHandler = makeCodeCheckHandler({
      callModel,
      loadStepText,
      scanSubmission: vi.fn().mockResolvedValue({ status: 'encrypted_content' }),
    });
    const resEnc = mockRes();
    await encryptedHandler(
      mockReq({
        body: {
          tutorialSlug: 'sample',
          stepNumber: 2,
          file: {
            fileName: 'locked.json',
            contentBase64: Buffer.from('{}').toString('base64'),
          },
        },
      }),
      resEnc
    );
    expect(resEnc.statusCode).toBe(422);
    expect(resEnc.jsonBody).toEqual({ error: 'encrypted_content' });

    const unavailHandler = makeCodeCheckHandler({
      callModel,
      loadStepText,
      scanSubmission: vi.fn().mockResolvedValue({ status: 'scan_unavailable', reason: 'unconfigured' }),
    });
    const resUnavail = mockRes();
    await unavailHandler(
      mockReq({
        body: {
          tutorialSlug: 'sample',
          stepNumber: 2,
          file: {
            fileName: 'clean.json',
            contentBase64: Buffer.from('{}').toString('base64'),
          },
        },
      }),
      resUnavail
    );
    expect(resUnavail.statusCode).toBe(503);
    expect(resUnavail.jsonBody).toEqual({ error: 'scan_unavailable' });
    expect(callModel).not.toHaveBeenCalled();
  });

  it('multi-file payload scans every file, validates required files from CodeCheckSpecs, and formats prompt (#3367 Phase 2)', async () => {
    const { CodeCheckSpecs } = cds.entities('com.sap.developers.ims');
    await UPDATE(CodeCheckSpecs)
      .set({
        files: JSON.stringify([
          { path: 'db/schema.cds', required: true },
          { path: 'srv/cat-service.cds', required: true },
        ]),
      })
      .where({ tutorial_ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', stepNumber: 2 });

    const callModel = passModel();
    const scanSubmission = vi.fn().mockResolvedValue({ status: 'clean' });
    const handler = makeCodeCheckHandler({ callModel, loadStepText, scanSubmission });

    // 1. Missing srv/cat-service.cds -> 400 missing_required_files (no LLM call)
    const missingRes = mockRes();
    await handler(
      mockReq({
        body: {
          tutorialSlug: 'sample',
          stepNumber: 2,
          files: [
            {
              path: 'db/schema.cds',
              contentBase64: Buffer.from('entity Books { key ID : UUID; }').toString('base64'),
            },
          ],
        },
      }),
      missingRes
    );
    expect(missingRes.statusCode).toBe(400);
    expect(missingRes.jsonBody).toEqual({
      error: 'missing_required_files',
      missingFiles: ['srv/cat-service.cds'],
    });
    expect(callModel).not.toHaveBeenCalled();

    // 2. Both required files present -> both scanned, LLM receives per-file sections
    scanSubmission.mockClear();
    const okRes = mockRes();
    await handler(
      mockReq({
        body: {
          tutorialSlug: 'sample',
          stepNumber: 2,
          files: [
            {
              path: 'db/schema.cds',
              contentBase64: Buffer.from('entity Books { key ID : UUID; }').toString('base64'),
            },
            {
              path: 'srv/cat-service.cds',
              contentBase64: Buffer.from('service CatalogService {}').toString('base64'),
            },
          ],
        },
      }),
      okRes
    );
    expect(okRes.statusCode).toBe(200);
    expect(scanSubmission).toHaveBeenCalledTimes(2);
    expect(callModel).toHaveBeenCalledTimes(1);
    expect(callModel.mock.calls[0][0].user).toContain('### File: db/schema.cds');
    expect(callModel.mock.calls[0][0].user).toContain('### File: srv/cat-service.cds');
  });

  it('rejects >5 files with 400 too_many_files and duplicate paths with 400 invalid_file (#3367 Phase 2)', async () => {
    const scanSubmission = vi.fn();
    const handler = makeCodeCheckHandler({ callModel: passModel(), loadStepText, scanSubmission });

    const sixFiles = Array.from({ length: 6 }, (_, i) => ({
      path: `f${i}.js`,
      contentBase64: Buffer.from('x').toString('base64'),
    }));
    const resTooMany = mockRes();
    await handler(
      mockReq({ body: { tutorialSlug: 'sample', stepNumber: 2, files: sixFiles } }),
      resTooMany
    );
    expect(resTooMany.statusCode).toBe(400);
    expect(resTooMany.jsonBody).toEqual({ error: 'too_many_files' });

    const dupFiles = [
      { path: 'src/index.js', contentBase64: Buffer.from('a').toString('base64') },
      { path: 'src/INDEX.js', contentBase64: Buffer.from('b').toString('base64') },
    ];
    const resDup = mockRes();
    await handler(
      mockReq({ body: { tutorialSlug: 'sample', stepNumber: 2, files: dupFiles } }),
      resDup
    );
    expect(resDup.statusCode).toBe(400);
    expect(resDup.jsonBody).toEqual({ error: 'invalid_file' });
    expect(scanSubmission).not.toHaveBeenCalled();
  });
});
