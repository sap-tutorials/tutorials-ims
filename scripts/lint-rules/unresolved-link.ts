// scripts/lint-rules/unresolved-link.ts
//
// Warns when a tutorial markdown file contains a markdown link whose destination
// is not rewritten by `resolveAttachmentLinks` or `resolveTutorialSlugLinks` and
// does not match the Hugo `render-link.html` safe-href allowlist (#2680).
//
// Without this rule, author typos such as:
//   - `[Title](tutorials.hana-dbx-remote-sources)` (invalid `tutorials.` prefix)
//   - `[Title](tutorials/hana-clients-x509)`       (missing leading `/`)
//   - `[Title](ttps://example.com)`                (malformed scheme)
//   - `[Title](../other-tutorial/)`                (relative traversal)
//   - `[Title](help.sap.com/docs/...)`             (missing `https://`)
// build without error, then silently collapse to `<a href="#">` on the live page.
//
// Severity: warning (not error). Advisory at lint time — does not break CI
// `--errors-only` builds while giving authors actionable feedback before merge.
//
// Single-source-of-truth: imports `isAttachmentPath` from `attachment-links.ts`
// and `resolveLegacySlugTarget` / `INLINE_CODE_OR_LINK_RE` from
// `tutorial-slug-links.ts` so parser and lint stay in sync.

import { isAttachmentPath } from '../parsers/attachment-links.js'
import { INLINE_CODE_OR_LINK_RE, resolveLegacySlugTarget } from '../parsers/tutorial-slug-links.js'
import type { LintFinding } from '../lint-tutorial-markdown.js'

// Mirrors hugo/layouts/_default/_markup/render-link.html ($safe allowlist).
const SAFE_RENDER_LINK_RE = /^(?:https?:\/\/|\/|#|mailto:)/i

// Common author mistake: writing `tutorials.<slug>` or `tutorial.<slug>` by
// analogy with legacy AEM's `group.<slug>` / `mission.<slug>`.
const INVALID_TUTORIAL_PREFIX_RE = /^tutorials?\.([a-z0-9][a-z0-9-]*)$/i

// Missing leading `/` on a site-relative path.
const MISSING_LEADING_SLASH_RE = /^(?:tutorials|groups|missions)\//i

// Typo in the `http(s)://` scheme (e.g. `ttps://...` or `!https://...`).
const MALFORMED_SCHEME_RE = /^(?:ttps?:\/\/|!https?:\/\/)/i

function isAllowlistedOrResolved(rawDest: string): boolean {
  // CommonMark permits angle-bracketed destinations like `(<https://example.com>)`.
  const dest = rawDest.startsWith('<') && rawDest.endsWith('>')
    ? rawDest.slice(1, -1)
    : rawDest

  if (SAFE_RENDER_LINK_RE.test(dest)) return true
  if (!dest.includes('../') && isAttachmentPath(dest)) return true
  if (resolveLegacySlugTarget(dest) !== null) return true
  return false
}

function buildMessage(dest: string): string {
  const invalidPrefix = INVALID_TUTORIAL_PREFIX_RE.exec(dest)
  if (invalidPrefix) {
    const slug = invalidPrefix[1].toLowerCase()
    return `Invalid tutorial link prefix "${dest}" — render-link will collapse it to "#". Use \`:tutorial[${slug}]\`, \`/tutorials/${slug}\`, or bare slug \`${slug}\`.`
  }
  if (MISSING_LEADING_SLASH_RE.test(dest)) {
    return `Missing leading "/" on site-relative link "${dest}" — render-link will collapse it to "#". Use \`/${dest}\`.`
  }
  if (MALFORMED_SCHEME_RE.test(dest)) {
    return `Malformed URL scheme in "${dest}" — render-link will collapse it to "#". Check the \`https://\` prefix.`
  }
  if (dest.includes('../')) {
    return `Relative traversal link "${dest}" is not resolved at build time and renders as "#". Use \`:tutorial[<slug>]\`, \`/tutorials/<slug>\`, or a full \`https://\` URL.`
  }
  return `Unresolved link destination "${dest}" is not an allowlisted URL scheme, attachment, or tutorial/group/mission slug — render-link will collapse it to "#". Use a full \`https://\` URL, a site-relative \`/...\` path, or \`:tutorial[...]\` / \`:group[...]\` / \`:mission[...]\`.`
}

export const unresolvedLinkRule = {
  id: 'unresolved-link',
  describe: 'Markdown link destination is not an allowlisted URL, attachment, or resolvable slug — render-link will collapse it to "#".',
  scan(slug: string, lines: string[], _rawLines: string[]): LintFinding[] {
    const findings: LintFinding[] = []

    // Skip YAML frontmatter block (`---` ... `---`) at the top of the file.
    let startIdx = 0
    if (lines.length > 0 && lines[0].trim() === '---') {
      for (let i = 1; i < lines.length; i++) {
        if (lines[i].trim() === '---') {
          startIdx = i + 1
          break
        }
      }
    }

    for (let i = startIdx; i < lines.length; i++) {
      const line = lines[i]
      if (!line || !line.includes('](')) continue

      // Reset stateful global regex before iterating.
      INLINE_CODE_OR_LINK_RE.lastIndex = 0
      for (const match of line.matchAll(INLINE_CODE_OR_LINK_RE)) {
        const codeSpan = match[1]
        const dest = match[3]
        if (codeSpan || !dest) continue
        if (isAllowlistedOrResolved(dest)) continue

        findings.push({
          rule: 'unresolved-link',
          slug,
          file: `${slug}.md`,
          line: i + 1,
          message: buildMessage(dest),
          excerpt: line.trim().slice(0, 100),
          severity: 'warning',
        })
      }
    }

    return findings
  },
}
