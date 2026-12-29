// test/unit/security-audit-2026-12-27-cds.test.js
//
// CDS in-memory SQLite regression tests for:
//   - HIGH-03: deny-by-default `pat-read` across ALL DeveloperService actions
//   - Adjudication *For fix + A-02: client_credentials technical token & non-sap.default sapId gate
//   - HIGH-04: display-name ownership removed from MyTutorialsView / AuthorService
//   - MED-12: cross-repo staged rules.vr slug ownership check against RepoCatalog & STAGE_META
//   - MED-03: AI graders block ROLE_GATED tutorials without Tutorial.PreRelease before model call
//   - NEW-03: publish session lock fencing & conditional stuck-manifest watchdog
//   - MED-17 & MED-18: PetSubmissions, PuzzleProgress, TutorialMonitors, EventRegistrations,
//     CatGameAwards, ChannelSubmissions, KgOnDemandRequests, and managed createdBy/modifiedBy erasure

import { describe, it, expect, beforeAll, vi } from 'vitest';
import cds from '@sap/cds';
import {
  assertStagingSlugRepoAllowed,
  upsertStageMeta,
  STAGED_ARTIFACT_KINDS,
} from '../../packages/core/staged-rules-vr-answers.js';
import { getOrProvisionDbUser, provisionDbUser } from '../../packages/core/resolve-db-user.js';
import { defaultLoadQuestion } from '../../srv/lib/validate-answer-question-loader.js';
import { defaultLoadChallengeAnswer } from '../../srv/lib/challenge-grade-question-loader.js';
import { dispatchCheckCode } from '../../srv/lib/code-check-tool.js';
import { createSessionHelpers } from '../../packages/content/content-publish-session.js';
import { cleanupStuckPublishing } from '../../srv/jobs/cleanup.js';
import { executeAnonymizationCascade } from '../../srv/lib/anonymization-cascade.js';

const { SELECT, INSERT, UPDATE, DELETE } = cds.ql;

describe('2026-12-27 Security Audit — CDS & DB regression suite', () => {
  const { GET } = cds.test('serve', '--project', '.', '--in-memory');

  beforeAll(async () => {
    await GET('/health');
  });

  it('HIGH-03: rejects every mutating DeveloperService action for a read-only PAT unless explicitly allowlisted', async () => {
    const devSrv = await cds.connect.to('DeveloperService');
    const ALLOWED_FOR_PAT_READ = new Set([
      'getProgress',
      'findTaskProgressByUserAndTasksIds',
      'countCompletedMissionsTotal',
      'countCompletedMissionsPercent',
      'getSlugMapping',
      'getMyCompletions',
      'getMyInProgress',
      'getMyFavorites',
      'getEventProgress',
      'getAppSpaceProgress',
      'getKhorosProfile',
      'getDeveloperMemoryProfile',
      'exportDeveloperMemories',
      'get_my_tutorials',
      'get_my_missions',
      'get_my_events',
      'get_my_completed_steps',
      'get_tutorial_step',
      'get_my_owned_tutorials',
      'get_my_tutorial_feedback',
      'check_slug_available',
      'search_taxonomy_tags',
      'get_my_memories',
      'optimize_sap_prompt',
      'getAbapWorkspaceIdentity',
      'getMyAbapWorkspaceStats',
      'getMyAbapWorkspace',
    ]);
    const INTERNAL_ONLY = new Set([
      'completeStepFor',
      'resetTutorialProgressFor',
      'manageDeveloperMemoryFor',
      'optimizeSapPromptFor',
    ]);

    const patReadUser = new cds.User({
      id: 'pat-reader@sap.com',
      roles: ['authenticated-user', 'pat-read'],
      attr: {},
    });
    patReadUser.tokenSource = 'pat';

    const actionDefs = Object.entries(devSrv.operations || {});
    expect(actionDefs.length).toBeGreaterThan(10);

    for (const [opName] of actionDefs) {
      if (ALLOWED_FOR_PAT_READ.has(opName) || INTERNAL_ONLY.has(opName)) continue;
      let rejectedStatus = null;
      try {
        await cds.tx({ user: patReadUser }, () =>
          devSrv.send({ event: opName, data: {} }),
        );
      } catch (err) {
        rejectedStatus = err?.status || err?.code;
      }
      expect(rejectedStatus, `Expected read-PAT rejection on ${opName}`).toBe(403);
    }
  });

  it('Adjudication *For fix & A-02: client_credentials token resolves actingSapId (never minting client row) and non-sap.default token does not claim sapId', async () => {
    const db = await cds.connect.to('db');
    const { Users } = cds.entities('com.sap.developers.ims');
    const learnerId = cds.utils.uuid();
    await db.run(INSERT.into(Users).entries({
      ID: learnerId,
      uuid: cds.utils.uuid(),
      sapId: 'I888777',
      email: 'learner888@sap.com',
      firstName: 'Real',
      lastName: 'Learner',
    }));

    const ccUser = new cds.User({
      id: 'sb-tutorials-ims!t99999',
      roles: ['InternalWrite'],
      authInfo: {
        token: {
          payload: {
            iss: 'https://sub.authentication.eu10.hana.ondemand.com/oauth/token',
            sub: 'sb-tutorials-ims!t99999',
            grant_type: 'client_credentials',
          },
          getPayload() { return this.payload; },
        },
      },
    });
    const resolved = await getOrProvisionDbUser(
      { user: ccUser },
      { sapId: 'I888777', ignoreRequestToken: true },
      ['ID'],
    );
    expect(resolved?.ID).toBe(learnerId);
    const clientRow = await db.run(SELECT.one.from(Users).where({ sapId: 'sb-tutorials-ims!t99999' }));
    expect(clientRow).toBeFalsy();

    // A-02: foreign-origin token with user_uuid='I888777' cannot claim sapId='I888777'
    const foreignUser = new cds.User({
      id: 'attacker@example.com',
      roles: ['authenticated-user'],
      attr: { email: 'attacker@example.com', given_name: 'Attacker', family_name: 'One' },
      authInfo: {
        token: {
          userId: 'I888777',
          payload: {
            iss: 'https://sub.authentication.eu10.hana.ondemand.com/oauth/token',
            sub: 'foreign-sub-1',
            origin: 'custom-idp',
            grant_type: 'authorization_code',
            user_uuid: 'I888777',
          },
          getPayload() { return this.payload; },
        },
      },
    });
    const mintedForeign = await provisionDbUser(foreignUser, ['ID', 'sapId']);
    expect(mintedForeign?.sapId).toBeNull();
  });

  it('HIGH-04: MyTutorialsView does not grant ownership by display name or when explicit ownerEmail belongs to someone else', async () => {
    const db = await cds.connect.to('db');
    const { Users, Tutorials, TutorialMeta, MyTutorialsView } = cds.entities('com.sap.developers.ims');
    const realOwnerId = cds.utils.uuid();
    const lookalikeId = cds.utils.uuid();
    const lookalikeUuid = cds.utils.uuid();
    const tut1 = cds.utils.uuid();
    const tut2 = cds.utils.uuid();

    await db.run(INSERT.into(Users).entries([
      { ID: realOwnerId, uuid: cds.utils.uuid(), sapId: 'I100100', email: 'real.owner@sap.com', firstName: 'Jane', lastName: 'Doe' },
      { ID: lookalikeId, uuid: lookalikeUuid, sapId: 'I200200', email: 'impostor@sap.com', firstName: 'Jane', lastName: 'Doe' },
    ]));
    await db.run(INSERT.into(Tutorials).entries([
      { ID: tut1, slug: 'high04-name-tut', title: 'Name Tut', status: 'ACTIVE' },
      { ID: tut2, slug: 'high04-email-conflict-tut', title: 'Conflict Tut', status: 'ACTIVE' },
    ]));
    await db.run(INSERT.into(TutorialMeta).entries([
      { ID: cds.utils.uuid(), tutorial_ID: tut1, owner: 'Jane Doe', ownerEmail: '' },
      { ID: cds.utils.uuid(), tutorial_ID: tut2, owner: 'impostor@sap.com', ownerEmail: 'real.owner@sap.com' },
    ]));

    const lookalikeMatches = await db.run(
      SELECT.from(MyTutorialsView).where({ userId: lookalikeUuid, tutorial_ID: { in: [tut1, tut2] } }),
    );
    expect(lookalikeMatches).toHaveLength(0);
  });

  it('MED-12: staging key for repo A is rejected when targeting repo B catalog or staged slugs', async () => {
    const db = await cds.connect.to('db');
    const { RepoCatalog } = cds.entities('com.sap.developers.ims');
    await db.run(INSERT.into(RepoCatalog).entries({
      slug: 'owned-by-tutorials-repo',
      owner: 'sap-tutorials',
      repo: 'Tutorials',
    }));

    const okCheck = await assertStagingSlugRepoAllowed(
      db,
      'owned-by-tutorials-repo',
      { role: 'staging', repo: 'tutorials' },
    );
    expect(okCheck.ok).toBe(true);

    const badCheck = await assertStagingSlugRepoAllowed(
      db,
      'owned-by-tutorials-repo',
      { role: 'staging', repo: 'abap-core-development' },
    );
    expect(badCheck.ok).toBe(false);
    expect(badCheck.status).toBe(403);
    expect(badCheck.error).toBe('repo_slug_mismatch');

    // Brand-new slug staged by repo A cannot be overwritten/deleted by repo B
    await upsertStageMeta(db, 'brand-new-pr-slug', {
      stageRev: 'abcd1234abcd1234',
      sourceRepo: 'tutorials',
      stagedKinds: { [STAGED_ARTIFACT_KINDS.VALIDATION_RULE]: true },
    });
    const crossNewCheck = await assertStagingSlugRepoAllowed(
      db,
      'brand-new-pr-slug',
      { role: 'staging', repo: 'eda' },
    );
    expect(crossNewCheck.ok).toBe(false);
    expect(crossNewCheck.error).toBe('repo_slug_mismatch');
  });

  it('MED-03: AI grading loaders & code-check block ROLE_GATED tutorials before invoking callModel', async () => {
    const db = await cds.connect.to('db');
    const { Tutorials, CodeCheckSpecs, ValidateAnswerSpecs, ChallengeAnswers, ChatSettings } =
      cds.entities('com.sap.developers.ims');
    const gatedId = cds.utils.uuid();
    await db.run(DELETE.from(ChatSettings));
    await db.run(INSERT.into(ChatSettings).entries({
      ID: cds.utils.uuid(),
      codeCheckEnabled: true,
      validateAnswerEnabled: true,
    }));
    await db.run(INSERT.into(Tutorials).entries({
      ID: gatedId,
      slug: 'med03-secret-prerelease',
      title: 'PreRelease Secret',
      status: 'ACTIVE',
      visibility: 'ROLE_GATED',
    }));
    await db.run(INSERT.into(CodeCheckSpecs).entries({
      ID: cds.utils.uuid(),
      tutorial_ID: gatedId,
      stepNumber: 1,
      goal: 'Secret goal',
      referenceSolution: 'TOP_SECRET_REF_CODE_12345',
    }));
    await db.run(INSERT.into(ValidateAnswerSpecs).entries({
      tutorial_ID: gatedId,
      stepNumber: 1,
      questionId: 'q1',
      questionText: 'Secret Q?',
      correctAnswer: 'TOP_SECRET_ANSWER',
      ruleType: 'exact-match',
      aiGrading: true,
    }));
    await db.run(INSERT.into(ChallengeAnswers).entries({
      tutorial_ID: gatedId,
      stepNumber: 1,
      nodeId: 'n1',
      prompt: 'Secret prompt',
      reference: 'TOP_SECRET_CHALLENGE',
    }));

    const regularUser = { id: 'learner@sap.com', is: () => false };
    const preReleaseUser = { id: 'reviewer@sap.com', is: (r) => r === 'Tutorial.PreRelease' };

    expect(await defaultLoadQuestion('med03-secret-prerelease', 1, 'q1', { user: regularUser })).toBeNull();
    expect(await defaultLoadQuestion('med03-secret-prerelease', 1, 'q1', { user: preReleaseUser })).toBeTruthy();

    expect(await defaultLoadChallengeAnswer('med03-secret-prerelease', 1, 'n1', { user: regularUser })).toBeNull();
    expect(await defaultLoadChallengeAnswer('med03-secret-prerelease', 1, 'n1', { user: preReleaseUser })).toBeTruthy();

    const callModel = vi.fn();
    const ccDenied = await dispatchCheckCode(
      { tutorialSlug: 'med03-secret-prerelease', stepNumber: 1, submittedCode: 'x = 1' },
      { user: regularUser, callModel, loadStepText: async () => null },
    );
    expect(ccDenied.errorReason).toBe('spec_missing');
    expect(callModel).not.toHaveBeenCalled();
  });

  it('NEW-03: commitSession rejects a fenced-out session that lost JobLocks ownership and watchdog spares fresh heartbeats', async () => {
    const db = await cds.connect.to('db');
    const { ContentManifest, JobLocks } = cds.entities('com.sap.developers.ims');
    const helpers = createSessionHelpers({
      namespace: 'com.sap.developers.ims',
    });

    await db.run(INSERT.into(ContentManifest).entries({
      version: 9991,
      status: 'PUBLISHING',
      sessionId: 'stale-session-1',
      trigger: 'test',
      initiator: 'test',
      fileCount: 0,
      totalSizeBytes: 0,
      lastAppendAt: new Date(Date.now() - 45 * 60_000).toISOString(),
    }));
    await db.run(DELETE.from(JobLocks).where({ jobName: 'content-publish' }));
    await db.run(INSERT.into(JobLocks).entries({
      jobName: 'content-publish',
      lockedBy: 'newer-session-2',
      lockedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
    }));

    await expect(helpers.commitSession({ sessionId: 'stale-session-1' })).rejects.toThrow(/lost lock ownership/i);
    await db.run(DELETE.from(JobLocks).where({ jobName: 'content-publish' }));

    // Fresh heartbeat should NOT be reaped by watchdog
    await db.run(UPDATE(ContentManifest).set({ lastAppendAt: new Date().toISOString() }).where({ version: 9991 }));
    const res = await cleanupStuckPublishing(30);
    expect(res.reaped).toBe(0);
    const row = await db.run(SELECT.one.from(ContentManifest).where({ version: 9991 }));
    expect(row.status).toBe('PUBLISHING');
    await db.run(DELETE.from(ContentManifest).where({ version: 9991 }));
  });

  it('MED-17 & MED-18: executeAnonymizationCascade deletes PetSubmissions & 4 user tables and scrubs email createdBy', async () => {
    const prevRing = process.env.PRINCIPAL_FINGERPRINT_KEYRING;
    process.env.PRINCIPAL_FINGERPRINT_KEYRING = JSON.stringify({
      active: 'k1',
      keys: { k1: Buffer.alloc(32, 7).toString('base64') },
    });
    const db = await cds.connect.to('db');
    const {
      Users,
      Petoberfests,
      PetSubmissions,
      Puzzles,
      PuzzleProgress,
      Tutorials,
      TutorialMonitors,
      ChannelSubmissions,
      KgOnDemandRequests,
    } = cds.entities('com.sap.developers.ims');

    const uid = cds.utils.uuid();
    const petEvtId = cds.utils.uuid();
    const puzId = cds.utils.uuid();
    const tutId = cds.utils.uuid();

    await db.run(INSERT.into(Users).entries({
      ID: uid,
      uuid: cds.utils.uuid(),
      sapId: 'I777666',
      email: 'erase-me@sap.com',
      firstName: 'Erase',
      lastName: 'Me',
      createdBy: 'erase-me@sap.com',
    }));
    await db.run(INSERT.into(Petoberfests).entries({ ID: petEvtId, slug: 'pet-2026', title: 'Pet 2026' }));
    await db.run(INSERT.into(PetSubmissions).entries({
      ID: cds.utils.uuid(),
      petoberfest_ID: petEvtId,
      user_ID: uid,
      petName: 'Fluffy',
      uploaderName: 'Erase Me',
      moderation: 'APPROVED',
    }));
    await db.run(INSERT.into(Puzzles).entries({ ID: puzId, slug: 'puz-erase-1', title: 'Puz' }));
    await db.run(INSERT.into(PuzzleProgress).entries({
      ID: cds.utils.uuid(),
      user_ID: uid,
      puzzle_ID: puzId,
      filledGrid: '{}',
    }));
    await db.run(INSERT.into(Tutorials).entries({
      ID: tutId,
      slug: 'tut-mon-erase',
      title: 'Mon Tut',
      createdBy: 'erase-me@sap.com',
    }));
    await db.run(INSERT.into(TutorialMonitors).entries({
      ID: cds.utils.uuid(),
      user_ID: uid,
      tutorial_ID: tutId,
    }));
    await db.run(INSERT.into(ChannelSubmissions).entries({
      ID: cds.utils.uuid(),
      kind: 'ADD',
      submitterId: 'erase-me@sap.com',
    }));
    await db.run(INSERT.into(KgOnDemandRequests).entries({
      ID: cds.utils.uuid(),
      query: 'erase-me secret query',
      normalizedKey: 'erase-me-secret-query',
      requestedBy: 'erase-me@sap.com',
    }));

    try {
      const userRow = await db.run(SELECT.one.from(Users).where({ ID: uid }));
      await executeAnonymizationCascade(userRow, db);

      expect(await db.run(SELECT.from(PetSubmissions).where({ user_ID: uid }))).toHaveLength(0);
      expect(await db.run(SELECT.from(PuzzleProgress).where({ user_ID: uid }))).toHaveLength(0);
      expect(await db.run(SELECT.from(TutorialMonitors).where({ user_ID: uid }))).toHaveLength(0);
      expect(await db.run(SELECT.from(KgOnDemandRequests).where({ requestedBy: 'erase-me@sap.com' }))).toHaveLength(0);
      const chSub = await db.run(SELECT.one.from(ChannelSubmissions).where({ submitterId: 'ANONYMIZED' }));
      expect(chSub).toBeTruthy();
      const updatedTut = await db.run(SELECT.one.from(Tutorials).where({ ID: tutId }));
      expect(updatedTut.createdBy).toBe('ANONYMIZED');
      const updatedUser = await db.run(SELECT.one.from(Users).where({ ID: uid }));
      expect(updatedUser.createdBy).toBe('ANONYMIZED');
    } finally {
      if (prevRing === undefined) delete process.env.PRINCIPAL_FINGERPRINT_KEYRING;
      else process.env.PRINCIPAL_FINGERPRINT_KEYRING = prevRing;
    }
  });
});
