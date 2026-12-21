import { createFenceTracker } from './fence-tracker.js'

// Legacy AEM conventions:
//   - Bare tutorial slug:  `[text](hana-cloud-mission-trial-2)` → `/tutorials/hana-cloud-mission-trial-2`
//   - Group shorthand:     `[text](group.hana-cloud-get-started)` → `/tutorials/group-hana-cloud-get-started`
//   - Mission shorthand:   `[text](mission.hana-cloud-clients)` → `/tutorials/mission-hana-cloud-clients`
//
// Legacy AEM's TutorialLinkRenderer resolved bare slugs, `group.<slug>`, and
// `mission.<slug>` centrally; the static Hugo build does not. Without rewriting
// them to site-relative `/tutorials/...` paths before Hugo renders, the #2680
// render-link XSS guard collapses any scheme-less destination to `href="#"`,
// leaving the link dead (issue #2752 for bare slugs; same root cause for
// `group.<slug>` / `mission.<slug>`).
//
// Detection is a SHAPE heuristic (no slug registry available at parse time):
// only lowercase canonical slugs (letters, digits, hyphens) — bare or prefixed
// with `group.` / `mission.` — are rewritten. Any other scheme-less destination
// (attachments, `../` traversal, invalid prefixes like `tutorials.<slug>`,
// anchors, URLs) is left untouched here and surfaced by the `unresolved-link`
// lint rule if render-link would collapse it to `#`.

// Tutorial/group/mission slugs are lowercase canonical: letters, digits, hyphens;
// must start with an alphanumeric. Deliberately rejects uppercase, extra dots
// (extensions), slashes, and `#`/`?` so only slug-shaped targets are rewritten.
const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/
const LEGACY_COLLECTION_RE = /^(group|mission)\.([a-z0-9][a-z0-9-]*)$/

export function isBareTutorialSlug(dest: string): boolean {
  return SLUG_RE.test(dest.trim())
}

/**
 * Resolve a legacy AEM shorthand link destination to its canonical site-relative
 * URL, or return `null` if `dest` is not a supported shorthand.
 *
 * Supported shorthands:
 *   - `<slug>`           → `/tutorials/<slug>`
 *   - `group.<slug>`     → `/tutorials/group-<slug>`
 *   - `mission.<slug>`   → `/tutorials/mission-<slug>`
 */
export function resolveLegacySlugTarget(dest: string): string | null {
  const trimmed = dest.trim()
  if (SLUG_RE.test(trimmed)) return `/tutorials/${trimmed}`
  const collection = LEGACY_COLLECTION_RE.exec(trimmed)
  if (collection) return `/tutorials/${collection[1]}-${collection[2]}`
  return null
}

// Alternation matching EITHER:
//   1. An inline code span (``...`` or `...`) so markdown link syntax inside
//      inline code is skipped verbatim (while backticks INSIDE a `[...](dest)`
//      link's text still match branch 2 because branch 2 starts at `[`).
//   2. A markdown link `[text](dest)` NOT preceded by `!` (image), supporting
//      one level of balanced brackets inside link text (e.g. `[Title [RAP100]](dest)`
//      and linked images `[![alt](img.png)](dest)`). Destination captured up to
//      whitespace or `)`, optional `"title"` preserved.
export const INLINE_CODE_OR_LINK_RE =
  /(``.*?``|`[^`]*`)|(?<!\!)(\[(?:[^\[\]]|\[[^\[\]]*\])*\]\()([^)\s]+)((?:\s+"[^"]*")?\))/g

/**
 * Rewrite legacy AEM tutorial, group, and mission shorthand link destinations
 * (`<slug>`, `group.<slug>`, `mission.<slug>`) to canonical `/tutorials/...` URLs.
 * Scheme/slash/anchor/attachment/`../` destinations are passed through unchanged.
 * Skips fenced code blocks and inline code spans.
 */
export function resolveTutorialSlugLinks(content: string): string {
  const fence = createFenceTracker()
  return content
    .split('\n')
    .map((line) => {
      if (fence(line)) return line // inside a code fence — leave verbatim
      return line.replace(INLINE_CODE_OR_LINK_RE, (m, codeSpan, open, dest, tail) => {
        if (codeSpan) return m // inside an inline code span — leave verbatim
        const target = resolveLegacySlugTarget(dest)
        if (!target) return m
        return `${open}${target}${tail}`
      })
    })
    .join('\n')
}
