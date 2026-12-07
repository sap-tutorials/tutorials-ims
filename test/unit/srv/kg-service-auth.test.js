// test/unit/srv/kg-service-auth.test.js
//
// Contract test: KnowledgeGraphService's read surface is anonymous;
// admin actions and writable projections remain scope-gated. The CDS
// service-level @requires drop is intentional — readers (incl. the
// public /tutorials/* sidebar and /explore page) must reach the read
// endpoints without sign-in.

import { describe, it, expect, beforeAll } from 'vitest'
import cds from '@sap/cds'
import path from 'node:path'

describe('KnowledgeGraphService auth annotations', () => {
  let csn
  beforeAll(async () => {
    csn = await cds.load(path.resolve(import.meta.dirname, '../../../srv/knowledge-graph-service.cds'))
  })

  it('keeps the service-level @requires open to anonymous readers', () => {
    const svc = csn.definitions['KnowledgeGraphService']
    // PR #857 pinned the service-level annotation to CAP's `'any'` pseudo-role,
    // which means "no authentication required" — i.e. the public read surface
    // stays open while admin actions carry their own KnowledgeGraph.Admin
    // requirement below. This is equivalent in posture to dropping the
    // annotation entirely, but makes the "public read" intent explicit in CDS.
    expect(svc['@requires']).toBe('any')
  })

  it('keeps KnowledgeGraph.Admin on every curation action', () => {
    // CSN may emit @requires as either a string or an array depending on
    // the source syntax. Normalize so the assertion is robust to either.
    const requiresList = (op) => {
      const r = op?.['@requires']
      if (r == null) return []
      return Array.isArray(r) ? r : [r]
    }

    const ADMIN_ACTIONS = [
      'runSparql', 'mergeConcepts', 'previewMerges',
      'vetoConcept', 'vetoEdge', 'triggerGraphRebuild',
    ]
    for (const name of ADMIN_ACTIONS) {
      const op = csn.definitions[`KnowledgeGraphService.${name}`]
      expect(op, name).toBeTruthy()
      expect(requiresList(op), name).toContain('KnowledgeGraph.Admin')
    }

    // Every bound action on Concepts must carry the admin scope. We
    // enumerate rather than hardcode names so a future bound action
    // added without @requires fails this contract test.
    const bound = csn.definitions['KnowledgeGraphService.Concepts']?.actions ?? {}
    const boundNames = Object.keys(bound)
    expect(boundNames.length, 'bound actions on Concepts').toBeGreaterThan(0)
    for (const name of boundNames) {
      expect(requiresList(bound[name]), `bound action ${name}`).toContain('KnowledgeGraph.Admin')
    }
  })

  it('reader operations carry no @requires (anonymous-allowed)', () => {
    const READER_OPS = ['neighborhood', 'pathBetween']
    for (const name of READER_OPS) {
      const op = csn.definitions[`KnowledgeGraphService.${name}`]
      expect(op, name).toBeTruthy()
      expect(op['@requires'], name).toBeUndefined()
    }
  })

  it('conceptsForUser requires an authenticated user (#3330 — was an anonymous IDOR)', () => {
    const op = csn.definitions['KnowledgeGraphService.conceptsForUser']
    expect(op).toBeTruthy()
    expect(op['@requires']).toBe('authenticated-user')
  })
})
