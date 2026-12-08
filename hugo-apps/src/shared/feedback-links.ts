/**
 * Shared helpers for tutorial feedback, GitHub issue reporting, and SAP Community Q&A links
 * (Issue #3149 Phase 1).
 */

export const GITHUB_TUTORIALS_ISSUES_URL = 'https://github.com/sap-tutorials/Tutorials/issues/new'
export const COMMUNITY_SEARCH_BASE_URL = 'https://community.sap.com/t5/forums/searchpage/tab/message'
export const COMMUNITY_ASK_URL = 'https://community.sap.com/t5/technology-q-a/qa-p/technology-questions'

const QUESTION_PHRASE_RE =
  /\b(how do i|how can i|how to|why does|why is|where do i|where can i|can someone|anyone know|please help|need help|getting an error|got an error|error in step|stuck on|stuck at|doesn't work|does not work|not working|fails with|failed with)\b/i

/**
 * Heuristic check for whether a feedback comment looks like a question or
 * troubleshooting blocker that expects a 2-way response.
 */
export function looksLikeQuestion(comment: string): boolean {
  const trimmed = (comment || '').trim()
  if (trimmed.length < 8) return false
  if (trimmed.includes('?')) return true
  return QUESTION_PHRASE_RE.test(trimmed)
}

export interface FeedbackLinkContext {
  slug: string
  title?: string
  pageUrl?: string
  step?: number | string | null
  comment?: string
}

/**
 * Build a pre-filled GitHub issue URL for a tutorial, including its title,
 * canonical/live URL, slug, active step (if known), and optional draft comment.
 */
export function buildGithubIssueUrl(ctx: FeedbackLinkContext): string {
  const slug = (ctx.slug || '').trim()
  const title = (ctx.title || '').trim() || slug || 'Tutorial issue'
  const issueTitle = title.startsWith('[Tutorial]:') ? title : `[Tutorial]: ${title}`
  const pageUrl = (ctx.pageUrl || '').trim() || (slug ? `https://developers.sap.com/tutorials/${slug}` : '')
  const stepNum = ctx.step !== undefined && ctx.step !== null && String(ctx.step).trim() !== ''
    ? String(ctx.step).trim()
    : ''
  const draft = (ctx.comment || '').trim()

  const lines: string[] = []
  if (pageUrl && slug) {
    lines.push(`**Tutorial:** [${title}](${pageUrl}) (\`${slug}\`)`)
  } else if (slug) {
    lines.push(`**Tutorial:** \`${slug}\``)
  }
  if (stepNum) {
    lines.push(`**Step:** Step ${stepNum}`)
  }
  lines.push('')
  lines.push('### What needs fixing or clarifying?')
  lines.push(draft || '_Describe the broken step, outdated screenshot, or typo here._')

  const params = new URLSearchParams({
    title: issueTitle,
    body: lines.join('\n'),
  })
  return `${GITHUB_TUTORIALS_ISSUES_URL}?${params.toString()}`
}

/**
 * Build a SAP Community forum search URL using the human-readable tutorial title
 * (rather than the raw hyphenated slug alone, which rarely matches forum posts).
 */
export function buildCommunitySearchUrl(ctx: Pick<FeedbackLinkContext, 'slug' | 'title'>): string {
  const title = (ctx.title || '').trim()
  const fallback = (ctx.slug || '').replace(/-/g, ' ').trim()
  const query = title || fallback || 'SAP Tutorial'
  const params = new URLSearchParams({ q: query })
  return `${COMMUNITY_SEARCH_BASE_URL}?${params.toString()}`
}

/**
 * Read tutorial context (title, URL, currently active step) from the live DOM when available.
 */
export function readPageFeedbackContext(fallbackSlug: string): FeedbackLinkContext {
  if (typeof document === 'undefined') {
    return { slug: fallbackSlug }
  }
  const html = document.documentElement
  const slug = html?.dataset?.pageSlug || fallbackSlug
  const title =
    html?.dataset?.pageTitle ||
    document.querySelector('h1')?.textContent?.trim() ||
    document.title ||
    ''
  const pageUrl = typeof window !== 'undefined' && window.location ? window.location.href : ''

  let step: string | null = null
  const pip = document.getElementById('tutorial-pip-launcher')
  if (pip?.dataset?.activeStep) {
    step = pip.dataset.activeStep
  } else {
    const openStep = document.querySelector<HTMLElement>('.tutorial-step[open], .tutorial-step.active')
    if (openStep?.id?.startsWith('step-')) {
      step = openStep.id.replace(/^step-/, '')
    }
  }

  return { slug, title, pageUrl, step }
}
