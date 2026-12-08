import { describe, it, expect } from 'vitest'
import { extractFrontmatter } from '../frontmatter.js'
import { renderHugoFrontmatter } from '../render-frontmatter.js'
import type { RenderHugoFrontmatterArgs } from '../render-frontmatter.js'

const baseArgs: RenderHugoFrontmatterArgs = {
  slug: 'cap-service-deploy',
  title: 'Deploy a CAP Business Service',
  description: 'Learn how to deploy a CAP service.',
  time: 20,
  level: 'beginner',
  tags: ['software-product>sap-btp'],
  primaryTag: 'software-product>sap-btp',
  author: 'Thomas Jung',
  authorProfile: 'https://github.com/jung-thomas',
  youWillLearn: ['Deploy to CF'],
  prerequisites: '',
  steps: [{ number: 1, title: 'Step 1', content: 'Body' }],
  nav: {
    slug: 'cap-service-deploy',
    title: 'Deploy a CAP Business Service',
    description: 'Learn how to deploy a CAP service.',
    time: 20,
    level: 'beginner',
    stepCount: 1,
    primaryTag: 'SAP BTP',
    displayTags: ['SAP BTP'],
    displayTagSlugs: ['software-product>sap-btp'],
    prev: null,
    next: null,
  },
  lastUpdated: '2026-12-01',
  createdAt: '2026-11-01',
  contributors: [],
}

describe('communityThreadUrl frontmatter (#3149 Phase 3)', () => {
  it('extracts valid community_thread_url on community.sap.com and rejects non-community URLs', () => {
    const validMd = `---
title: My Tutorial
time: 10
community_thread_url: https://community.sap.com/t5/technology-q-a/my-thread/qaq-p/12345
---
### Step 1
Hello`
    const parsedValid = extractFrontmatter(validMd)
    expect(parsedValid.frontmatter.communityThreadUrl).toBe(
      'https://community.sap.com/t5/technology-q-a/my-thread/qaq-p/12345',
    )

    const invalidMd = `---
title: My Tutorial
time: 10
community_thread_url: https://evil.example.com/phish
---
### Step 1
Hello`
    const parsedInvalid = extractFrontmatter(invalidMd)
    expect(parsedInvalid.frontmatter.communityThreadUrl).toBeUndefined()
  })

  it('serializes communityThreadUrl into Hugo frontmatter when present', () => {
    const out = renderHugoFrontmatter({
      ...baseArgs,
      communityThreadUrl: 'https://community.sap.com/t5/technology-q-a/my-thread/qaq-p/12345',
    })
    expect(out).toContain(
      'communityThreadUrl: https://community.sap.com/t5/technology-q-a/my-thread/qaq-p/12345',
    )
  })
})
