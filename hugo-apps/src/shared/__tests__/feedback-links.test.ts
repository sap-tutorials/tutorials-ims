// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest'
import {
  looksLikeQuestion,
  buildGithubIssueUrl,
  buildCommunitySearchUrl,
  readPageFeedbackContext,
} from '../feedback-links'

describe('looksLikeQuestion (#3149)', () => {
  it('returns false for short or purely sentiment comments', () => {
    expect(looksLikeQuestion('')).toBe(false)
    expect(looksLikeQuestion('Why?')).toBe(false) // too short (< 8 chars)
    expect(looksLikeQuestion('Great tutorial, very clear steps!')).toBe(false)
    expect(looksLikeQuestion('Step 3 was really helpful.')).toBe(false)
  })

  it('detects question marks in substantive comments', () => {
    expect(looksLikeQuestion('Where do I find the service key in BTP cockpit?')).toBe(true)
    expect(looksLikeQuestion('Is this supported on trial accounts?')).toBe(true)
  })

  it('detects common troubleshooting / blocker phrases without a question mark', () => {
    expect(looksLikeQuestion('I am stuck on step 4 when deploying the MTA')).toBe(true)
    expect(looksLikeQuestion('Getting an error when running cds watch locally')).toBe(true)
    expect(looksLikeQuestion('Step 2 does not work with Node 22')).toBe(true)
    expect(looksLikeQuestion('Please help with the authentication setup')).toBe(true)
  })
})

describe('buildGithubIssueUrl (#3149)', () => {
  it('includes tutorial title, URL, slug, step number, and pre-filled comment', () => {
    const url = buildGithubIssueUrl({
      slug: 'cap-service-deploy',
      title: 'Deploy a CAP Business Service',
      pageUrl: 'https://developers.sap.com/tutorials/cap-service-deploy',
      step: 3,
      comment: 'Step 3 cf push command fails with missing buildpack.',
    })
    const parsed = new URL(url)
    expect(parsed.origin + parsed.pathname).toBe(
      'https://github.com/sap-tutorials/Tutorials/issues/new',
    )
    expect(parsed.searchParams.get('title')).toBe('[Tutorial]: Deploy a CAP Business Service')
    const body = parsed.searchParams.get('body') || ''
    expect(body).toContain('[Deploy a CAP Business Service](https://developers.sap.com/tutorials/cap-service-deploy)')
    expect(body).toContain('(`cap-service-deploy`)')
    expect(body).toContain('**Step:** Step 3')
    expect(body).toContain('Step 3 cf push command fails with missing buildpack.')
  })

  it('falls back gracefully when optional fields are omitted', () => {
    const url = buildGithubIssueUrl({ slug: 'abap-create-project' })
    const parsed = new URL(url)
    expect(parsed.searchParams.get('title')).toBe('[Tutorial]: abap-create-project')
    const body = parsed.searchParams.get('body') || ''
    expect(body).toContain('https://developers.sap.com/tutorials/abap-create-project')
    expect(body).not.toContain('**Step:**')
  })
})

describe('buildCommunitySearchUrl (#3149)', () => {
  it('searches by the human-readable tutorial title instead of the raw hyphenated slug', () => {
    const url = buildCommunitySearchUrl({
      slug: 'abap-environment-trial-onboarding',
      title: 'Set Up an SAP BTP ABAP Environment Trial',
    })
    const parsed = new URL(url)
    expect(parsed.origin + parsed.pathname).toBe(
      'https://community.sap.com/t5/forums/searchpage/tab/message',
    )
    expect(parsed.searchParams.get('q')).toBe('Set Up an SAP BTP ABAP Environment Trial')
  })

  it('humanizes the slug when title is absent', () => {
    const url = buildCommunitySearchUrl({ slug: 'cap-service-deploy' })
    const parsed = new URL(url)
    expect(parsed.searchParams.get('q')).toBe('cap service deploy')
  })
})

describe('readPageFeedbackContext (#3149)', () => {
  beforeEach(() => {
    document.documentElement.dataset.pageSlug = 'my-slug'
    document.documentElement.dataset.pageTitle = 'My Tutorial Title'
    document.body.innerHTML = '<div id="tutorial-pip-launcher" data-active-step="4"></div>'
  })

  it('reads slug, title, and activeStep from the page DOM', () => {
    const ctx = readPageFeedbackContext('fallback-slug')
    expect(ctx.slug).toBe('my-slug')
    expect(ctx.title).toBe('My Tutorial Title')
    expect(ctx.step).toBe('4')
  })
})
