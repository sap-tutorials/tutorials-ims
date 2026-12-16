// test/unit/srv/graph-node-detail.test.js
//
// Unit tests for GET /graph/node-detail (#3497 Phase 1):
//   - 400 for missing/malformed id
//   - 404 for non-ACTIVE concepts (DRAFT, RETIRED)
//   - 404 for UNLISTED / ROLE_GATED tutorials
//   - 200 for ACTIVE concept with aliases + Naming Center public fields ONLY
//     (asserts zero leakage of EXCLUDED_NAMING_COLUMNS)
//   - 200 for LISTED tutorial and external entities (e.g. teched-session, help-doc)

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EXCLUDED_NAMING_COLUMNS } from '../../../srv/lib/ontology/ontology-service-handlers.js';

describe('buildNodeDetailPayload (#3497)', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('returns 400 for missing or malformed id', async () => {
    const { buildNodeDetailPayload } = await import('../../../srv/lib/graph-node-detail-route.js');
    expect((await buildNodeDetailPayload({}, '')).status).toBe(400);
    expect((await buildNodeDetailPayload({}, 'bad-no-colon')).status).toBe(400);
    expect((await buildNodeDetailPayload({}, 'zz:unknown-type')).status).toBe(400);
    expect((await buildNodeDetailPayload({}, 'c:../../etc/passwd')).status).toBe(400);
  });

  it('returns 404 for non-ACTIVE concepts (visibility gate)', async () => {
    vi.doMock('@sap/cds', () => ({
      default: {
        log: () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }),
        entities: (ns) => (ns === 'com.sap.developers.ims' ? { Concepts: 'Concepts' } : {}),
      },
    }));
    const db = {
      run: vi.fn().mockResolvedValueOnce({ ID: '1', slug: 'secret-draft', name: 'Draft', status: 'DRAFT' }),
    };
    const { buildNodeDetailPayload } = await import('../../../srv/lib/graph-node-detail-route.js');
    const res = await buildNodeDetailPayload(db, 'c:secret-draft');
    expect(res.status).toBe(404);
  });

  it('returns 404 for UNLISTED, ROLE_GATED, or INACTIVE tutorials (visibility + status gates)', async () => {
    vi.doMock('@sap/cds', () => ({
      default: {
        log: () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }),
        entities: (ns) => (ns === 'com.sap.developers.ims' ? { Tutorials: 'Tutorials' } : {}),
      },
    }));
    const db = {
      run: vi.fn()
        .mockResolvedValueOnce({ ID: '1', slug: 'unlisted-tut', title: 'Hidden', status: 'ACTIVE', visibility: 'UNLISTED' })
        .mockResolvedValueOnce({ ID: '2', slug: 'gated-tut', title: 'Gated', status: 'ACTIVE', visibility: 'ROLE_GATED' })
        .mockResolvedValueOnce({ ID: '3', slug: 'deleted-tut', title: 'Deleted', status: 'INACTIVE', visibility: 'LISTED' }),
    };
    const { buildNodeDetailPayload } = await import('../../../srv/lib/graph-node-detail-route.js');
    expect((await buildNodeDetailPayload(db, 't:unlisted-tut')).status).toBe(404);
    expect((await buildNodeDetailPayload(db, 't:gated-tut')).status).toBe(404);
    expect((await buildNodeDetailPayload(db, 't:deleted-tut')).status).toBe(404);
  });

  it('returns 404 for unpublished or INACTIVE missions/groups and 200 for published ACTIVE mission', async () => {
    vi.doMock('@sap/cds', () => ({
      default: {
        log: () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }),
        entities: (ns) => (ns === 'com.sap.developers.ims' ? { Missions: 'Missions', Groups: 'Groups' } : {}),
      },
    }));
    const db = {
      run: vi.fn()
        .mockResolvedValueOnce({ ID: 'm1', slug: 'draft-mission', title: 'Draft', status: 'ACTIVE', published: false })
        .mockResolvedValueOnce({ ID: 'm2', slug: 'inactive-mission', title: 'Old', status: 'INACTIVE', published: true })
        .mockResolvedValueOnce({ ID: 'g1', slug: 'draft-group', title: 'Draft Group', status: 'ACTIVE', published: false })
        .mockResolvedValueOnce({ ID: 'm3', slug: 'live-mission', title: 'Live Mission', status: 'ACTIVE', published: true })
        .mockResolvedValueOnce({ description: 'Public mission description.' }),
    };
    const { buildNodeDetailPayload } = await import('../../../srv/lib/graph-node-detail-route.js');
    expect((await buildNodeDetailPayload(db, 'm:draft-mission')).status).toBe(404);
    expect((await buildNodeDetailPayload(db, 'm:inactive-mission')).status).toBe(404);
    expect((await buildNodeDetailPayload(db, 'g:draft-group')).status).toBe(404);
    const live = await buildNodeDetailPayload(db, 'm:live-mission');
    expect(live.status).toBe(200);
    expect(live.body.label).toBe('Live Mission');
    expect(live.body.url).toBe('/mission.live-mission.html');
  });

  it('decodes percent-encoded tag slugs (e.g. x:topic%3Emachine-learning) for DB lookup', async () => {
    vi.doMock('@sap/cds', () => ({
      default: {
        log: () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }),
        entities: (ns) => (ns === 'com.sap.developers.ims' ? { Tags: 'Tags' } : {}),
      },
    }));
    const db = {
      run: vi.fn().mockResolvedValueOnce({ name: 'topic>machine-learning', label: 'Machine Learning' }),
    };
    const { buildNodeDetailPayload } = await import('../../../srv/lib/graph-node-detail-route.js');
    const res = await buildNodeDetailPayload(db, 'x:topic%3Emachine-learning');
    expect(res.status).toBe(200);
    expect(res.body.label).toBe('Machine Learning');
    expect(res.body.url).toBe('/browse/?tag=topic%3Emachine-learning');
    // Verify the SELECT looked up the decoded tag name
    const queryArg = db.run.mock.calls[0][0];
    expect(JSON.stringify(queryArg)).toContain('topic>machine-learning');
  });

  it('resolves product node labels via software-product><slug> in Tags (#3497)', async () => {
    vi.doMock('@sap/cds', () => ({
      default: {
        log: () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }),
        entities: (ns) => (ns === 'com.sap.developers.ims' ? { Tags: 'Tags' } : {}),
      },
    }));
    const db = {
      run: vi.fn().mockResolvedValueOnce([
        { name: 'software-product>sap-btp', label: 'SAP Business Technology Platform' },
      ]),
    };
    const { buildNodeDetailPayload } = await import('../../../srv/lib/graph-node-detail-route.js');
    const res = await buildNodeDetailPayload(db, 'p:sap-btp');
    expect(res.status).toBe(200);
    expect(res.body.label).toBe('SAP Business Technology Platform');
    expect(JSON.stringify(db.run.mock.calls[0][0])).toContain('software-product>sap-btp');
  });

  it('returns 200 for ACTIVE concept with public Naming Center fields and ZERO excluded columns', async () => {
    vi.doMock('@sap/cds', () => ({
      default: {
        log: () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }),
        entities: (ns) => (ns === 'com.sap.developers.ims'
          ? {
            Concepts: 'Concepts',
            ConceptAliases: 'ConceptAliases',
            NamingEntries: 'NamingEntries',
            KgCommunity: 'KgCommunity',
            TopicClusters: 'TopicClusters',
          }
          : {}),
      },
    }));

    const db = {
      run: vi.fn()
        // 1. Concepts scalar row
        .mockResolvedValueOnce({ ID: 'c1', slug: 'cap', name: 'SAP Cloud Application Programming Model', status: 'ACTIVE' })
        // 2. Description snippet
        .mockResolvedValueOnce({ description: 'Framework of languages, libraries, and tools for enterprise services.' })
        // 3. ConceptAliases
        .mockResolvedValueOnce([{ alias: '@sap/cds' }])
        // 4. NamingEntries (only public columns selected)
        .mockResolvedValueOnce({
          requestId: 'NC-1',
          slug: 'sap-cap',
          canonicalName: 'SAP Cloud Application Programming Model',
          nameType: 'Framework',
          productCategory: 'SAP BTP',
          approvedAbbreviation: 'CAP',
          formerlyKnownAs: '["Cloud Application Programming"]',
        })
        // 5. KgCommunity
        .mockResolvedValueOnce({ communityFingerprint: 'fp-cap' })
        // 6. TopicClusters
        .mockResolvedValueOnce({ slug: 'cap-ecosystem', label: 'CAP Ecosystem', curatedLabel: 'CAP & CDS' }),
    };

    const { buildNodeDetailPayload } = await import('../../../srv/lib/graph-node-detail-route.js');
    const res = await buildNodeDetailPayload(db, 'c:cap');
    expect(res.status).toBe(200);
    expect(res.body.label).toBe('SAP Cloud Application Programming Model');
    expect(res.body.url).toBe('/concepts/cap/');
    expect(res.body.aliases).toContain('@sap/cds');
    expect(res.body.aliases).toContain('CAP');
    expect(res.body.aliases).toContain('Cloud Application Programming');
    expect(res.body.cluster).toEqual({ slug: 'cap-ecosystem', label: 'CAP & CDS' });
    expect(res.body.naming.approvedAbbreviation).toBe('CAP');
    expect(res.body.ontology.classIri).toBe('kg:Concept');

    // Verify no excluded Naming Center column is present anywhere in response or SQL
    const serialized = JSON.stringify(res.body);
    for (const excluded of EXCLUDED_NAMING_COLUMNS) {
      expect(serialized).not.toContain(`"${excluded}"`);
    }
  });

  it('returns 200 with external URL for TechEd session', async () => {
    vi.doMock('@sap/cds', () => ({
      default: {
        log: () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }),
        entities: (ns) => (ns === 'com.sap.developers.ims.external' ? { TechEdSessions: 'TechEdSessions' } : {}),
      },
    }));

    const db = {
      run: vi.fn().mockResolvedValueOnce({
        ID: 'te1',
        slug: 'te26-ad100',
        title: 'Build AI Agents with CAP',
        url: 'https://www.sap.com/events/teched/ad100',
        sessionCode: 'AD100',
        venue: 'BERLIN',
        room: 'Hall 2',
      }),
    };
    const { buildNodeDetailPayload } = await import('../../../srv/lib/graph-node-detail-route.js');
    const res = await buildNodeDetailPayload(db, 'tes:te26-ad100');
    expect(res.status).toBe(200);
    expect(res.body.url).toBe('https://www.sap.com/events/teched/ad100');
    expect(res.body.isExternalUrl).toBe(true);
    expect(res.body.meta.sessionCode).toBe('AD100');
  });
});
