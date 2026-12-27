// test/unit/granite-harden-3330.test.js
// Regression guards for #3330 (Granite harden): service projections, approuter
// allowlist, workflow script-injection, protocol/SSL hardening, GraphQL boundary.
import { describe, it, expect, beforeAll } from 'vitest'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const require = createRequire(import.meta.url)
const cds = require('@sap/cds')
const { printSchema } = require('graphql')
const { generateSchema4 } = require('@cap-js/graphql/lib/schema')
const { publicGraphQLServices } = require('../../srv/lib/graphql-public-services.cjs')

const root = path.resolve(import.meta.dirname, '../..')
const read = (p) => readFileSync(path.join(root, p), 'utf8')

let csn
beforeAll(async () => {
  csn = await cds.load(path.join(root, 'srv'))
})

describe('#3330 service projections', () => {
  it('DevtoberfestService is Admin-only', () => {
    expect(csn.definitions.DevtoberfestService['@requires']).toBe('Admin')
  })

  it.each(['CodeCheckSubmissions', 'ValidateAnswerSubmissions', 'TaskRecords'])(
    'AuthorService.%s does not expose the learner reference', (name) => {
      const el = csn.definitions[`AuthorService.${name}`].elements
      expect(el.user).toBeUndefined()
      expect(el.user_ID).toBeUndefined()
    })

  it('AuthorService.TaskRecords does not expose free-text progressNote', () => {
    expect(csn.definitions['AuthorService.TaskRecords'].elements.progressNote).toBeUndefined()
  })

  it('CronService is not mounted on any protocol', () => {
    expect(csn.definitions['com.sap.developers.ims.CronService']['@protocol']).toBe('none')
  })

  it('conceptsForUser requires authentication', () => {
    expect(csn.definitions['KnowledgeGraphService.conceptsForUser']['@requires']).toBe('authenticated-user')
  })
})

describe('#3330 approuter anonymous /graph allowlist', () => {
  const xsApp = JSON.parse(read('approuter/xs-app.json'))
  const route = xsApp.routes.find(r => typeof r.source === 'string' && r.source.startsWith('^/graph/(neighborhood') && r.authenticationType === 'none')
  const re = new RegExp(route.source)

  it.each(['/graph/Concepts', "/graph/Concepts?$top=5", "/graph/conceptsForUser(userId='x')"])(
    'does not allow anonymous access to %s', (p) => {
      expect(re.test(p)).toBe(false)
    })

  it.each(['/graph/PublishedConcepts', "/graph/neighborhood(slug='x')", '/graph/searchKG'])(
    'still allows anonymous access to %s', (p) => {
      expect(re.test(p)).toBe(true)
    })
})

describe('#3330 workflow script injection', () => {
  // Only `run:` script bodies matter; `env:`/`with:`/`if:` expressions are safe.
  const TAINTED = /\$\{\{\s*(github\.event\.(client_payload|action|head_commit|pull_request|issue|comment)[^}]*|inputs\.slugs?\b[^}]*|inputs\.ai-author-build-cap[^}]*|steps\.[\w-]+\.outputs\.(effective_reason|bad_slug)[^}]*)\}\}/
  for (const file of ['.github/workflows/rebuild-content.yml', '.github/workflows/rebuild-content-qa.yml']) {
    it(`${file} does not interpolate untrusted values into run: scripts`, () => {
      const lines = read(file).split(/\r?\n/)
      const offenders = []
      let inRun = false, indent = 0
      lines.forEach((line, i) => {
        const m = line.match(/^(\s*)(?:- )?run:\s*(.*)$/)
        if (m) {
          indent = m[1].length
          inRun = m[2] === '|' || m[2] === '>' || m[2] === '|-'
          if (!inRun && TAINTED.test(m[2])) offenders.push(`${i + 1}: ${line.trim()}`)
          return
        }
        if (inRun) {
          const cur = line.match(/^(\s*)\S/)
          if (cur && cur[1].length <= indent) { inRun = false; return }
          if (TAINTED.test(line)) offenders.push(`${i + 1}: ${line.trim()}`)
        }
      })
      expect(offenders).toEqual([])
    })
  }
})

describe('#3330 HANA operational scripts validate certificates', () => {
  it.each([
    'check-orphan-views.cjs', 'backfill-group-mission-fields.cjs', 'reconcile-tutorials-legacyid.cjs',
    'migrate-from-hana.js', '_probe-ims-user.cjs', '_probe-ims-hana.cjs',
  ])('%s', (f) => {
    const src = read(`scripts/${f}`)
    expect(src).not.toMatch(/sslValidateCertificate:\s*false/)
    expect(src).toMatch(/sslValidateCertificate:\s*true/)
  })
})

describe('#3330 GraphQL association boundary', () => {
  const schema = () => {
    const model = cds.linked(csn)
    const services = Object.fromEntries(['KnowledgeGraphService', 'SearchService', 'DeveloperService']
      .map(name => [name, new cds.ApplicationService(name, model)]))
    return printSchema(generateSchema4(publicGraphQLServices(services)))
  }

  it('removes private DB entities and PII fields from the traversable schema', () => {
    const sdl = schema()
    for (const t of ['UserIdentities', 'UserMetaData', 'PrizeRecords', 'AccomplishmentRecords',
      'DeveloperEnvironmentTabs', 'DeveloperEnvironmentLinks', 'TutorialMeta', 'TutorialRepositories',
      'MyTutorialsByUserId', 'EventLogo']) {
      expect(sdl, t).not.toContain(`com_sap_developers_ims_${t}`)
    }
    const users = sdl.match(/type com_sap_developers_ims_Users \{[^}]*\}/)?.[0] ?? ''
    expect(users).toContain('displayName')
    for (const f of ['sapId', 'email', 'uuid', 'taskRecords', 'identities', 'metadata', 'firstName', 'lastName', 'khorosId']) {
      expect(users, f).not.toMatch(new RegExp(`\\b${f}\\b`))
    }
    const events = sdl.match(/type com_sap_developers_ims_Events \{[^}]*\}/)?.[0] ?? ''
    expect(events).not.toMatch(/\btaskRecords\b/)
  })

  it('strips Concepts, TutorialContributors, and raw Tutorials from anonymous /graphql/public (#MED-02)', () => {
    const model = cds.linked(csn)
    const pubServices = Object.fromEntries(['KnowledgeGraphService', 'SearchService']
      .map(name => [name, new cds.ApplicationService(name, model)]))
    const anonSdl = printSchema(generateSchema4(publicGraphQLServices(pubServices, { anonymous: true })))
    expect(anonSdl).not.toContain('KnowledgeGraphService_Concepts')
    expect(anonSdl).not.toContain('com_sap_developers_ims_TutorialContributors')
    expect(anonSdl).not.toContain('com_sap_developers_ims_Tutorials')
    expect(anonSdl).toContain('KnowledgeGraphService_PublishedConcepts')
  })

  it('gates static /qa/* and /prerelease/* directories before the anonymous catch-all in xs-app.json (#MED-01)', () => {
    const xsApp = JSON.parse(read('approuter/xs-app.json'))
    const qaIdx = xsApp.routes.findIndex(r => r.source === '^/qa/(.*)$')
    const preIdx = xsApp.routes.findIndex(r => r.source === '^/prerelease/(.*)$')
    const catchAllIdx = xsApp.routes.findIndex(r => r.source === '^(.*)$')
    expect(qaIdx).toBeGreaterThanOrEqual(0)
    expect(preIdx).toBeGreaterThanOrEqual(0)
    expect(qaIdx).toBeLessThan(catchAllIdx)
    expect(preIdx).toBeLessThan(catchAllIdx)
    expect(xsApp.routes[qaIdx].authenticationType).toBe('xsuaa')
    expect(xsApp.routes[qaIdx].scope).toBe('$XSAPPNAME.Tutorial.Author')
    expect(xsApp.routes[qaIdx].identityProvider).toBe('sap.default')
    expect(xsApp.routes[preIdx].authenticationType).toBe('xsuaa')
    expect(xsApp.routes[preIdx].scope).toBe('$XSAPPNAME.Tutorial.PreRelease')
  })
})
