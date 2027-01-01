// test/unit/admin-curation-tools.test.js
//
// Unit tests for Issue #3393 — Agent Mass-Curation via AdminService (MCP + CLI):
//   - curate_homepage_shelves (dry-run default, human-edit protection, validation, commit + audit + rebuild)
//   - curate_for_you_candidates (personaTag validation, min:3 cohort guard, upsert/patch/deactivate)
//   - curate_missions_and_groups (create, patchMetadata, setHierarchy, addItems, removeItems, 409 draft-lock)
//   - curate_concepts (slug/name/description bounds, APPROVED/REVIEWED protection, publish/unpublish/retire)
//   - list_homepage_shelves, list_for_you_candidates, get_mission_or_group_detail
//   - scripts/admin-curate.cjs CLI spec parsing & execution (cli:<user> initiator attribution)

import { describe, it, expect, beforeAll, vi } from 'vitest';
import path from 'node:path';
import cds from '@sap/cds';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  parseArgs,
  normalizeSpec,
  applyCliRuntimeDefaults,
  settlePendingRebuild,
  executeSpecWithService,
  formatDiffReport,
} = require('../../scripts/admin-curate.cjs');

import {
  handleCurateHomepageShelves,
  handleCurateForYouCandidates,
  handleCurateMissionsAndGroups,
  handleCurateConcepts,
  handleListHomepageShelves,
  handleListForYouCandidates,
  handleGetMissionOrGroupDetail,
} from '../../srv/lib/admin-curation-tools.js';

const schemaPath = path.join(process.cwd(), 'srv', 'admin-service-mcp.cds');

describe('AdminService Batch Curation Tools (#3393)', () => {
  let adminSrv;
  let Entities;

  beforeAll(async () => {
    await cds.deploy(schemaPath).to('sqlite::memory:');
    adminSrv = await cds
      .serve('AdminService')
      .from(schemaPath)
      .with(path.join(process.cwd(), 'srv', 'admin-service.js'));
    Entities = cds.entities('com.sap.developers.ims');

    const {
      HomepageShelves,
      HomepageForYouCandidates,
      Tutorials,
      Missions,
      Groups,
      Tags,
      Concepts,
    } = Entities;

    // Seed baseline Tags
    await INSERT.into(Tags).entries([
      {
        ID: 'tag-ai-uuid',
        legacyId: 9101,
        name: 'SAP Business AI',
        label: 'Business AI',
        titlePath: 'Topic : SAP Business AI',
      },
      {
        ID: 'tag-cap-uuid',
        legacyId: 9102,
        name: 'SAP Cloud Application Programming Model',
        label: 'CAP',
        titlePath: 'Software Product : SAP Cloud Application Programming Model',
      },
    ]);

    // Seed baseline Tutorials for Mission/Group hierarchy resolution
    await INSERT.into(Tutorials).entries([
      {
        ID: 'tut-curation-1',
        legacyId: 8101,
        slug: 'joule-agent-quickstart',
        title: 'Joule Agent Quickstart',
        status: 'ACTIVE',
      },
      {
        ID: 'tut-curation-2',
        legacyId: 8102,
        slug: 'joule-agent-mcp-tools',
        title: 'Connect MCP Tools to Joule Agents',
        status: 'ACTIVE',
      },
      {
        ID: 'tut-curation-3',
        legacyId: 8103,
        slug: 'joule-agent-deploy',
        title: 'Deploy a Joule Agent to BTP',
        status: 'ACTIVE',
      },
    ]);

    // Seed a baseline HomepageShelves row with authoringStatus = 'REVIEWED'
    await INSERT.into(HomepageShelves).entries([
      {
        ID: 'shelf-reviewed-1',
        verb: 'AI',
        shelf: 'START_HERE',
        sortOrder: 10,
        title: 'Joule Studio Best Practices',
        url: 'https://btp-ai-bp.docs.sap/joule',
        description: 'Official best practices for Joule Studio agents',
        tagline: 'Human-reviewed tagline',
        whyItMatters: 'Human-reviewed whyItMatters paragraph',
        authoringStatus: 'REVIEWED',
        isExternal: true,
        isActive: true,
        personaTags: ['role:developer', 'role:architect'],
        personaWeight: 5,
        personaHidden: [],
      },
    ]);

    // Seed a healthy baseline For-You candidate pool (>=3 per cohort:
    // role:developer, role:architect, role:sysadmin, role:student, deployment:onprem)
    const allCohorts = [
      'role:developer',
      'role:architect',
      'role:sysadmin',
      'role:student',
      'deployment:onprem',
    ];
    await INSERT.into(HomepageForYouCandidates).entries([
      {
        ID: 'fy-base-1',
        kind: 'tutorial',
        targetSlug: 'joule-agent-quickstart',
        title: 'Joule Agent Quickstart',
        personaTags: allCohorts,
        personaWeight: 5,
        active: true,
      },
      {
        ID: 'fy-base-2',
        kind: 'tutorial',
        targetSlug: 'joule-agent-mcp-tools',
        title: 'Connect MCP Tools to Joule Agents',
        personaTags: allCohorts,
        personaWeight: 4,
        active: true,
      },
      {
        ID: 'fy-base-3',
        kind: 'tutorial',
        targetSlug: 'joule-agent-deploy',
        title: 'Deploy a Joule Agent to BTP',
        personaTags: allCohorts,
        personaWeight: 4,
        active: true,
      },
    ]);

    // Seed an APPROVED Concept
    await INSERT.into(Concepts).entries([
      {
        ID: 'concept-approved-1',
        slug: 'joule-studio-curation-test',
        name: 'Joule Studio Curation Test',
        description: 'Human-approved definition of Joule Studio that must not be clobbered.',
        descriptionStatus: 'APPROVED',
        status: 'ACTIVE',
        publishedAt: new Date().toISOString(),
        publishedBy: 'curator@sap.com',
      },
    ]);
  });

  // ── A. curate_homepage_shelves ─────────────────────────────────────────────

  describe('curate_homepage_shelves', () => {
    it('defaults to dryRun: true, returns structured before/after diffs, and does not write to DB', async () => {
      const auditSpy = vi.fn();
      const scheduleSpy = vi.fn();

      const res = await handleCurateHomepageShelves.call(adminSrv, {
        data: {
          ops: [
            {
              op: 'upsert',
              verb: 'AI',
              shelf: 'TOOLS',
              title: 'Joule Studio CLI',
              url: 'https://www.npmjs.com/package/@sap/joule-studio-cli',
              description: 'Command-line tool for Joule Studio',
              personaTags: ['role:developer'],
              personaWeight: 4,
            },
          ],
        },
        user: { id: 'agent@sap.com' },
        _audit: auditSpy,
        _schedule: scheduleSpy,
        reject: (code, msg) => {
          throw Object.assign(new Error(msg), { code });
        },
      });

      expect(res.dryRun).toBe(true);
      expect(res.summary).toEqual({
        total: 1,
        inserted: 1,
        updated: 0,
        deactivated: 0,
        unchanged: 0,
        warnings: 0,
      });
      expect(res.diffs).toHaveLength(1);
      expect(res.diffs[0].before).toBeNull();
      expect(res.diffs[0].after.title).toBe('Joule Studio CLI');
      expect(res.diffs[0].after.personaTags).toEqual(['role:developer']);
      expect(auditSpy).not.toHaveBeenCalled();
      expect(scheduleSpy).not.toHaveBeenCalled();

      // Verify DB was not mutated during dryRun
      const row = await SELECT.one
        .from(Entities.HomepageShelves)
        .where({ verb: 'AI', url: 'https://www.npmjs.com/package/@sap/joule-studio-cli' });
      expect(row).toBeFalsy();
    });

    it('protects REVIEWED rows from tagline/whyItMatters/url overwrites unless allowOverwriteReviewed=true', async () => {
      const auditSpy = vi.fn();
      const scheduleSpy = vi.fn();

      // 1. Attempt to overwrite tagline & whyItMatters without allowOverwriteReviewed
      const guardedRes = await handleCurateHomepageShelves.call(adminSrv, {
        data: {
          dryRun: false,
          ops: [
            {
              op: 'patch',
              ID: 'shelf-reviewed-1',
              tagline: 'AI-overwritten tagline',
              whyItMatters: 'AI-overwritten whyItMatters',
              personaWeight: 8,
            },
          ],
        },
        user: { id: 'agent@sap.com' },
        _audit: auditSpy,
        _schedule: scheduleSpy,
        reject: (code, msg) => {
          throw Object.assign(new Error(msg), { code });
        },
      });

      expect(guardedRes.dryRun).toBe(false);
      expect(guardedRes.summary.warnings).toBe(1);
      expect(guardedRes.diffs[0].humanEditedWarning).toBe(true);
      expect(guardedRes.diffs[0].after.tagline).toBe('Human-reviewed tagline');
      expect(guardedRes.diffs[0].after.whyItMatters).toBe('Human-reviewed whyItMatters paragraph');
      expect(guardedRes.diffs[0].after.personaWeight).toBe(8);

      const dbRow1 = await SELECT.one
        .from(Entities.HomepageShelves)
        .where({ ID: 'shelf-reviewed-1' });
      expect(dbRow1.tagline).toBe('Human-reviewed tagline');
      expect(dbRow1.personaWeight).toBe(8);
      expect(auditSpy).toHaveBeenCalledWith(
        'admin.curate_homepage_shelves',
        expect.objectContaining({
          tool: 'curate_homepage_shelves',
          initiator: 'mcp:agent@sap.com',
        })
      );
      expect(scheduleSpy).toHaveBeenCalledWith('mcp:curate_homepage_shelves', {
        mode: 'catalog-only',
      });

      // 2. Confirm overwrite with allowOverwriteReviewed: true
      const confirmedRes = await handleCurateHomepageShelves.call(adminSrv, {
        data: {
          dryRun: false,
          allowOverwriteReviewed: true,
          ops: [
            {
              op: 'patch',
              ID: 'shelf-reviewed-1',
              tagline: 'Explicitly confirmed tagline',
            },
          ],
        },
        user: { id: 'agent@sap.com' },
        _audit: auditSpy,
        _schedule: scheduleSpy,
        reject: (code, msg) => {
          throw Object.assign(new Error(msg), { code });
        },
      });

      expect(confirmedRes.diffs[0].humanEditedWarning).toBe(false);
      expect(confirmedRes.diffs[0].after.tagline).toBe('Explicitly confirmed tagline');
      const dbRow2 = await SELECT.one
        .from(Entities.HomepageShelves)
        .where({ ID: 'shelf-reviewed-1' });
      expect(dbRow2.tagline).toBe('Explicitly confirmed tagline');
    });

    it('rejects invalid personaTags and oversized column lengths with 400', async () => {
      const reject = vi.fn((code, msg) => {
        throw Object.assign(new Error(msg), { code });
      });

      await expect(
        handleCurateHomepageShelves.call(adminSrv, {
          data: {
            ops: [
              {
                op: 'upsert',
                verb: 'AI',
                shelf: 'START_HERE',
                title: 'Bad Persona Tag Row',
                url: 'https://sap.com/bad-persona',
                personaTags: ['role:ninja'],
              },
            ],
          },
          reject,
        })
      ).rejects.toThrow(/Unknown persona tag/);

      await expect(
        handleCurateHomepageShelves.call(adminSrv, {
          data: {
            ops: [
              {
                op: 'upsert',
                verb: 'AI',
                shelf: 'START_HERE',
                title: 'x'.repeat(125),
                url: 'https://sap.com/oversized-title',
              },
            ],
          },
          reject,
        })
      ).rejects.toThrow(/exceeds max length of 120/);
    });
  });

  // ── B. curate_for_you_candidates ───────────────────────────────────────────

  describe('curate_for_you_candidates', () => {
    it('rejects any batch that drops a persona cohort below the min:3 threshold', async () => {
      const reject = vi.fn((code, msg) => {
        throw Object.assign(new Error(msg), { code });
      });

      // Deactivating fy-base-3 drops all 5 cohorts from 3 to 2 -> must reject 400
      await expect(
        handleCurateForYouCandidates.call(adminSrv, {
          data: {
            dryRun: true,
            ops: [
              {
                op: 'deactivate',
                targetSlug: 'joule-agent-deploy',
              },
            ],
          },
          reject,
        })
      ).rejects.toThrow(/cohort coverage drops below minimum \(3\)/);
      expect(reject).toHaveBeenCalledWith(400, expect.stringContaining('role:developer'));
    });

    it('upserts and patches For-You candidates when all cohort counts stay >= 3', async () => {
      const auditSpy = vi.fn();
      const scheduleSpy = vi.fn();

      const res = await handleCurateForYouCandidates.call(adminSrv, {
        data: {
          dryRun: false,
          ops: [
            {
              op: 'upsert',
              kind: 'shelf',
              targetSlug: 'https://btp-ai-bp.docs.sap/joule',
              title: 'Joule Studio Best Practices Guide',
              description: 'End-to-end guide for Joule Studio AI agents',
              personaTags: ['role:developer', 'role:architect'],
              personaWeight: 7,
              sortOrder: 40,
            },
          ],
        },
        user: { id: 'curator@sap.com' },
        _audit: auditSpy,
        _schedule: scheduleSpy,
        reject: (code, msg) => {
          throw Object.assign(new Error(msg), { code });
        },
      });

      expect(res.dryRun).toBe(false);
      expect(res.summary.inserted).toBe(1);
      expect(res.diffs[0].after.personaWeight).toBe(7);
      expect(auditSpy).toHaveBeenCalledWith(
        'admin.curate_for_you_candidates',
        expect.objectContaining({
          tool: 'curate_for_you_candidates',
          initiator: 'mcp:curator@sap.com',
        })
      );
      expect(scheduleSpy).toHaveBeenCalledWith('mcp:curate_for_you_candidates', {
        mode: 'catalog-only',
      });
    });
  });

  // ── C. curate_missions_and_groups ──────────────────────────────────────────

  describe('curate_missions_and_groups', () => {
    it('creates a mission with hierarchy, patches metadata, adds/removes items, and triggers rebuild on commit', async () => {
      const auditSpy = vi.fn();
      const scheduleSpy = vi.fn();
      const reject = (code, msg) => {
        throw Object.assign(new Error(msg), { code });
      };

      // 1. Create mission with 2 tutorials and primaryTag resolution
      const createRes = await handleCurateMissionsAndGroups.call(adminSrv, {
        data: {
          dryRun: false,
          ops: [
            {
              op: 'create',
              kind: 'MISSION',
              slug: 'build-joule-agents-mission',
              title: 'Build AI Agents with Joule Studio',
              description: 'Learn to build, connect, and deploy Joule Studio agents.',
              primaryTag: 'topic>sap-business-ai',
              experience: 'intermediate',
              items: ['joule-agent-quickstart', 'joule-agent-mcp-tools'],
            },
          ],
        },
        user: { id: 'author@sap.com' },
        _audit: auditSpy,
        _schedule: scheduleSpy,
        reject,
      });

      expect(createRes.summary.inserted).toBe(1);
      expect(createRes.diffs[0].after.slug).toBe('build-joule-agents-mission');
      expect(createRes.diffs[0].after.primaryTagRef_ID).toBe('tag-ai-uuid');
      expect(createRes.diffs[0].after.items).toEqual([
        {
          slug: 'joule-agent-quickstart',
          taskType: 'TUTORIAL',
          taskLegacyId: 8101,
          itemOrder: 10,
        },
        {
          slug: 'joule-agent-mcp-tools',
          taskType: 'TUTORIAL',
          taskLegacyId: 8102,
          itemOrder: 20,
        },
      ]);
      expect(scheduleSpy).toHaveBeenCalledWith('mcp:curate_missions_and_groups', {
        mode: 'catalog-only',
      });

      // 2. addItems + removeItems
      const addRes = await handleCurateMissionsAndGroups.call(adminSrv, {
        data: {
          dryRun: false,
          ops: [
            {
              op: 'addItems',
              kind: 'MISSION',
              slug: 'build-joule-agents-mission',
              items: ['joule-agent-deploy'],
            },
          ],
        },
        user: { id: 'author@sap.com' },
        _audit: auditSpy,
        _schedule: scheduleSpy,
        reject,
      });
      expect(addRes.diffs[0].after.items.map((i) => i.slug)).toEqual([
        'joule-agent-quickstart',
        'joule-agent-mcp-tools',
        'joule-agent-deploy',
      ]);

      const removeRes = await handleCurateMissionsAndGroups.call(adminSrv, {
        data: {
          dryRun: false,
          ops: [
            {
              op: 'removeItems',
              kind: 'MISSION',
              slug: 'build-joule-agents-mission',
              items: ['joule-agent-mcp-tools'],
            },
          ],
        },
        user: { id: 'author@sap.com' },
        _audit: auditSpy,
        _schedule: scheduleSpy,
        reject,
      });
      expect(removeRes.diffs[0].after.items).toEqual([
        {
          slug: 'joule-agent-quickstart',
          taskType: 'TUTORIAL',
          taskLegacyId: 8101,
          itemOrder: 10,
        },
        {
          slug: 'joule-agent-deploy',
          taskType: 'TUTORIAL',
          taskLegacyId: 8103,
          itemOrder: 20,
        },
      ]);
    });

    it('rejects with 409 Conflict when an active Fiori Elements draft exists on Missions or Groups', async () => {
      const mission = await SELECT.one
        .from(Entities.Missions)
        .where({ slug: 'build-joule-agents-mission' });
      expect(mission).toBeTruthy();

      const draftUuid = '00000000-0000-0000-0000-00000000d9af';
      const { DraftAdministrativeData } = cds.entities('DRAFT');
      const MissionsDrafts = adminSrv.entities.Missions.drafts;
      await INSERT.into(DraftAdministrativeData).entries({
        DraftUUID: draftUuid,
        CreationDateTime: new Date().toISOString(),
        CreatedByUser: 'admin@sap.com',
        LastChangeDateTime: new Date().toISOString(),
        LastChangedByUser: 'admin@sap.com',
        InProcessByUser: 'admin@sap.com',
        DraftIsCreatedByMe: true,
        DraftIsProcessedByMe: true,
      });
      await INSERT.into(MissionsDrafts).entries({
        ID: mission.ID,
        title: 'In-progress Admin UI Draft',
        slug: mission.slug,
        DraftAdministrativeData_DraftUUID: draftUuid,
      });

      try {
        const reject = vi.fn((code, msg) => {
          throw Object.assign(new Error(msg), { code });
        });

        await expect(
          handleCurateMissionsAndGroups.call(adminSrv, {
            data: {
              dryRun: true,
              ops: [
                {
                  op: 'patchMetadata',
                  kind: 'MISSION',
                  slug: 'build-joule-agents-mission',
                  title: 'Colliding Agent Title',
                },
              ],
            },
            reject,
          })
        ).rejects.toThrow(/Active draft exists/);
        expect(reject).toHaveBeenCalledWith(409, expect.stringContaining('Missions.drafts'));
      } finally {
        await DELETE.from(MissionsDrafts).where({ ID: mission.ID });
        await DELETE.from(DraftAdministrativeData).where({ DraftUUID: draftUuid });
      }
    });
  });

  // ── D. curate_concepts ─────────────────────────────────────────────────────

  describe('curate_concepts', () => {
    it('enforces slug/name/description bounds and preserves APPROVED descriptions unless allowOverwriteReviewed=true', async () => {
      const auditSpy = vi.fn();
      const scheduleSpy = vi.fn();
      const reject = vi.fn((code, msg) => {
        throw Object.assign(new Error(msg), { code });
      });

      // Invalid non-kebab slug -> 400
      await expect(
        handleCurateConcepts.call(adminSrv, {
          data: {
            ops: [{ op: 'upsert', slug: 'Bad_Slug!', name: 'Bad', description: 'Valid length description over 20 chars.' }],
          },
          reject,
        })
      ).rejects.toThrow(/lowercase kebab-case/);

      // Too short description (<20 chars) -> 400
      await expect(
        handleCurateConcepts.call(adminSrv, {
          data: {
            ops: [{ op: 'upsert', slug: 'short-desc', name: 'Short', description: 'Too short' }],
          },
          reject,
        })
      ).rejects.toThrow(/20\.\.500 characters/);

      // Attempt to overwrite APPROVED concept description without allowOverwriteReviewed
      const guarded = await handleCurateConcepts.call(adminSrv, {
        data: {
          dryRun: false,
          ops: [
            {
              op: 'patch',
              slug: 'joule-studio-curation-test',
              name: 'Joule Studio (Updated Name)',
              description: 'Attempted overwrite of an already-approved concept description.',
            },
          ],
        },
        user: { id: 'kg-admin@sap.com' },
        _audit: auditSpy,
        _schedule: scheduleSpy,
        reject,
      });

      expect(guarded.diffs[0].humanEditedWarning).toBe(true);
      expect(guarded.diffs[0].after.name).toBe('Joule Studio (Updated Name)');
      expect(guarded.diffs[0].after.description).toBe(
        'Human-approved definition of Joule Studio that must not be clobbered.'
      );

      // Upsert new concept + retire it
      const upsertRes = await handleCurateConcepts.call(adminSrv, {
        data: {
          dryRun: false,
          ops: [
            {
              op: 'upsert',
              slug: 'agentic-orchestration-test',
              name: 'Agentic Orchestration',
              description:
                'Multi-agent routing and policy governance across Joule Studio and Agent Gateway.',
            },
          ],
        },
        user: { id: 'kg-admin@sap.com' },
        _audit: auditSpy,
        _schedule: scheduleSpy,
        reject,
      });
      expect(upsertRes.summary.inserted).toBe(1);
      expect(upsertRes.diffs[0].after.status).toBe('ACTIVE');
      expect(upsertRes.diffs[0].after.publishedAt).toBeTruthy();

      const retireRes = await handleCurateConcepts.call(adminSrv, {
        data: {
          dryRun: false,
          ops: [{ op: 'retire', slug: 'agentic-orchestration-test' }],
        },
        user: { id: 'kg-admin@sap.com' },
        _audit: auditSpy,
        _schedule: scheduleSpy,
        reject,
      });
      expect(retireRes.summary.deactivated).toBe(1);
      expect(retireRes.diffs[0].after.status).toBe('VETOED');
      expect(retireRes.diffs[0].after.publishedAt).toBeNull();
    });
  });

  // ── Read-only inspection tools & CLI runner ────────────────────────────────

  describe('Inspection tools and CLI runner (scripts/admin-curate.cjs)', () => {
    it('lists shelves, for-you candidates, and mission details via read-only tools', async () => {
      const shelves = await handleListHomepageShelves.call(adminSrv, {
        data: { verb: 'AI' },
      });
      expect(shelves.some((s) => s.ID === 'shelf-reviewed-1')).toBe(true);

      const candidates = await handleListForYouCandidates.call(adminSrv, {
        data: { kind: 'shelf' },
      });
      expect(candidates.some((c) => c.targetSlug === 'https://btp-ai-bp.docs.sap/joule')).toBe(
        true
      );

      const detail = await handleGetMissionOrGroupDetail.call(adminSrv, {
        data: { kind: 'MISSION', slugOrId: 'build-joule-agents-mission' },
        reject: (code, msg) => {
          throw Object.assign(new Error(msg), { code });
        },
      });
      expect(detail.slug).toBe('build-joule-agents-mission');
      expect(detail.hasActiveDraft).toBe(false);
      expect(detail.items).toHaveLength(2);
    });

    it('parses CLI arguments (dryRun default vs --commit) and executes multi-section specs through AdminService', async () => {
      const dryArgs = parseArgs(['--env', 'prod', '--file', 'changes.json']);
      expect(dryArgs.env).toBe('prod');
      expect(dryArgs.dryRun).toBe(true);
      expect(dryArgs.commit).toBe(false);

      const commitArgs = parseArgs(['--env', 'dev', '--file', 'changes.json', '--commit']);
      expect(commitArgs.env).toBe('dev');
      expect(commitArgs.dryRun).toBe(false);
      expect(commitArgs.commit).toBe(true);
      expect(commitArgs.noRebuild).toBe(false);

      const noRebuildArgs = parseArgs([
        '--env', 'prod', '--file', 'changes.json', '--commit', '--no-rebuild',
      ]);
      expect(noRebuildArgs.noRebuild).toBe(true);

      // Runtime defaults: enable GitHub App for remote CF envs when unset, preserve explicit overrides, leave local untouched
      const prodEnv = {};
      applyCliRuntimeDefaults('prod', prodEnv);
      expect(prodEnv.USE_GITHUB_APP).toBe('true');

      const devEnv = {};
      applyCliRuntimeDefaults('dev', devEnv);
      expect(devEnv.USE_GITHUB_APP).toBe('true');

      const explicitOffEnv = { USE_GITHUB_APP: 'false' };
      applyCliRuntimeDefaults('prod', explicitOffEnv);
      expect(explicitOffEnv.USE_GITHUB_APP).toBe('false');

      const localEnv = {};
      applyCliRuntimeDefaults('local', localEnv);
      expect(localEnv.USE_GITHUB_APP).toBeUndefined();

      // Rebuild settlement: flush on commit, cancel on --no-rebuild or dry-run
      const fakeTrigger = {
        flushPendingRebuild: vi.fn(async () => ({ dispatched: true, mode: 'catalog-only', environment: 'prod', status: 204 })),
        cancelPendingRebuild: vi.fn(() => ({ cancelled: true })),
      };
      const flushed = await settlePendingRebuild({ dryRun: false, noRebuild: false }, fakeTrigger);
      expect(flushed.dispatched).toBe(true);
      expect(fakeTrigger.flushPendingRebuild).toHaveBeenCalledTimes(1);

      const skippedNoRebuild = await settlePendingRebuild({ dryRun: false, noRebuild: true }, fakeTrigger);
      expect(skippedNoRebuild).toEqual({ dispatched: false, skipped: true, reason: 'no-rebuild-flag', cancelled: true });
      expect(fakeTrigger.cancelPendingRebuild).toHaveBeenCalledTimes(1);

      const skippedDryRun = await settlePendingRebuild({ dryRun: true, noRebuild: false }, fakeTrigger);
      expect(skippedDryRun).toEqual({ dispatched: false, skipped: true, reason: 'dry-run', cancelled: true });
      expect(fakeTrigger.cancelPendingRebuild).toHaveBeenCalledTimes(2);

      const spec = {
        homepageShelves: [
          {
            op: 'upsert',
            verb: 'BUILD',
            shelf: 'TOOLS',
            title: 'CAP MCP Server Guide',
            url: 'https://cap.cloud.sap/docs/mcp',
            description: 'Expose CAP services as MCP tools',
            personaTags: ['role:developer'],
          },
        ],
      };
      const normalized = normalizeSpec(spec);
      expect(normalized).toHaveLength(1);
      expect(normalized[0].action).toBe('curate_homepage_shelves');

      const out = await executeSpecWithService(adminSrv, spec, {
        dryRun: true,
        user: 'cli-tester@sap.com',
      });
      expect(out.dryRun).toBe(true);
      expect(out.initiator).toBe('cli:cli-tester@sap.com');
      expect(out.results.curate_homepage_shelves.summary.inserted).toBe(1);

      const report = formatDiffReport(out, 'dev');
      expect(report).toContain('DRY-RUN');
      expect(report).toContain('BUILD:https://cap.cloud.sap/docs/mcp');
    });

    it('curates GROUP hierarchy (create + setHierarchy) and enforces 409 draft-lock on Groups.drafts', async () => {
      const reject = vi.fn((code, msg) => {
        throw Object.assign(new Error(msg), { code });
      });

      const createGrp = await handleCurateMissionsAndGroups.call(adminSrv, {
        data: {
          dryRun: false,
          ops: [
            {
              op: 'create',
              kind: 'GROUP',
              slug: 'joule-agent-foundations-group',
              title: 'Joule Agent Foundations Group',
              primaryTag: 'topic>sap-business-ai',
              items: ['joule-agent-quickstart'],
            },
          ],
        },
        user: { id: 'author@sap.com' },
        _audit: vi.fn(),
        _schedule: vi.fn(),
        reject,
      });
      expect(createGrp.summary.inserted).toBe(1);
      expect(createGrp.diffs[0].after.items).toHaveLength(1);

      const setGrp = await handleCurateMissionsAndGroups.call(adminSrv, {
        data: {
          dryRun: false,
          ops: [
            {
              op: 'setHierarchy',
              kind: 'GROUP',
              slug: 'joule-agent-foundations-group',
              items: ['joule-agent-quickstart', 'joule-agent-deploy'],
            },
          ],
        },
        user: { id: 'author@sap.com' },
        _audit: vi.fn(),
        _schedule: vi.fn(),
        reject,
      });
      expect(setGrp.diffs[0].after.items.map((i) => i.slug)).toEqual([
        'joule-agent-quickstart',
        'joule-agent-deploy',
      ]);

      // Draft lock on Groups.drafts
      const grp = await SELECT.one
        .from(Entities.Groups)
        .where({ slug: 'joule-agent-foundations-group' });
      const draftUuid = '00000000-0000-0000-0000-00000000d9b0';
      const { DraftAdministrativeData } = cds.entities('DRAFT');
      const GroupsDrafts = adminSrv.entities.Groups.drafts;
      await INSERT.into(DraftAdministrativeData).entries({
        DraftUUID: draftUuid,
        CreationDateTime: new Date().toISOString(),
        CreatedByUser: 'admin@sap.com',
        LastChangeDateTime: new Date().toISOString(),
        LastChangedByUser: 'admin@sap.com',
        InProcessByUser: 'admin@sap.com',
        DraftIsCreatedByMe: true,
        DraftIsProcessedByMe: true,
      });
      await INSERT.into(GroupsDrafts).entries({
        ID: grp.ID,
        title: 'Group Draft in Progress',
        slug: grp.slug,
        DraftAdministrativeData_DraftUUID: draftUuid,
      });
      try {
        await expect(
          handleCurateMissionsAndGroups.call(adminSrv, {
            data: {
              dryRun: true,
              ops: [
                {
                  op: 'setHierarchy',
                  kind: 'GROUP',
                  slug: 'joule-agent-foundations-group',
                  items: ['joule-agent-quickstart'],
                },
              ],
            },
            reject,
          })
        ).rejects.toThrow(/Active draft exists/);
        expect(reject).toHaveBeenCalledWith(409, expect.stringContaining('Groups.drafts'));
      } finally {
        await DELETE.from(GroupsDrafts).where({ ID: grp.ID });
        await DELETE.from(DraftAdministrativeData).where({ DraftUUID: draftUuid });
      }
    });

    it('declares all 4 curation actions and 3 inspection functions on AdminService in srv/admin-service-mcp.cds with @requires scopes', () => {
      const defs = adminSrv.model.definitions;
      expect(defs['AdminService.curate_homepage_shelves']?.['@requires']).toBe('Admin');
      expect(defs['AdminService.curate_for_you_candidates']?.['@requires']).toBe('Admin');
      expect(defs['AdminService.curate_missions_and_groups']?.['@requires']).toEqual([
        'Admin',
        'Tutorial.Author',
      ]);
      expect(defs['AdminService.curate_concepts']?.['@requires']).toEqual([
        'Admin',
        'KnowledgeGraph.Admin',
      ]);
      expect(defs['AdminService.list_homepage_shelves']?.['@requires']).toBe('Admin');
      expect(defs['AdminService.list_for_you_candidates']?.['@requires']).toBe('Admin');
      expect(defs['AdminService.get_mission_or_group_detail']?.['@requires']).toEqual([
        'Admin',
        'Tutorial.Author',
      ]);
    });
  });
});
