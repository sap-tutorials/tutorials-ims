/**
 * Strips dangerous HTML tags and attributes from tutorial content
 * while preserving safe structural/formatting tags.
 *
 * Used in the Hugo build path where `unsafe = true` renders raw HTML.
 *
 * Path A of issue #136 (#140): replaces the previous regex sanitizer with
 * the `sanitize-html` package — DOM-aware, allowlist-based, handles malformed
 * HTML the way browsers do. Contiguous Markdown outside code fences is
 * sanitized together: HTML tags and attributes may span multiple lines.
 */

import sanitizeHtml from 'sanitize-html'
import MarkdownIt from 'markdown-it'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'

const MARKDOWN = new MarkdownIt({ html: true })

// Optional @sap-tutorials/cap-native HTML5 sanitizer acceleration.
// Indirect specifier keeps esbuild's prebuild:parsers-bundle from attempting
// to inline platform-specific .node binaries.
const _require = createRequire(import.meta.url)
const NATIVE_MODULE_SPECIFIER = '@sap-tutorials/cap-native'
interface NativeHtmlSanitizer {
  sanitizeTutorialHtml: (
    input: string,
    options?: { allowedIframeHostnames?: string[]; allowDataUrls?: boolean },
  ) => string
}
let _nativeCache: NativeHtmlSanitizer | null | undefined
let _nativeLoader: () => unknown = () => _require(NATIVE_MODULE_SPECIFIER)

function isNativeBypassed(): boolean {
  return (
    process.env.CAP_NATIVE_GUARDRAILS_BYPASS === 'true'
    || process.env.CAP_NATIVE_COMPUTE_BYPASS === 'true'
  )
}

function getNativeHtmlSanitizer(): NativeHtmlSanitizer | null {
  if (isNativeBypassed()) return null
  if (_nativeCache !== undefined) return _nativeCache
  try {
    const mod = _nativeLoader() as Partial<NativeHtmlSanitizer> | null | undefined
    _nativeCache = mod && typeof mod.sanitizeTutorialHtml === 'function'
      ? (mod as NativeHtmlSanitizer)
      : null
  } catch {
    _nativeCache = null
  }
  return _nativeCache
}

export function _setNativeHtmlSanitizerLoaderForTest(loader: (() => unknown) | null = null): void {
  _nativeCache = undefined
  _nativeLoader = typeof loader === 'function'
    ? loader
    : () => _require(NATIVE_MODULE_SPECIFIER)
}

export function _isNativeHtmlSanitizerActiveForTest(): boolean {
  return getNativeHtmlSanitizer() !== null
}

// Standard semantic / structural HTML safe to render in tutorial content.
// Derived from a 2026-05-31 scan of the live 1397-tutorial catalog.
const SEMANTIC_TAGS = [
  'a', 'abbr', 'b', 'blockquote', 'br', 'code', 'dd', 'del', 'details',
  'div', 'dl', 'dt', 'em', 'figcaption', 'figure',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr',
  'i', 'img', 'ins', 'kbd', 'li', 'mark', 'ol', 'p', 'pre',
  'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'summary', 'sup',
  'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr',
  'u', 'ul', 'var',
]

// Iframe host allowlist — author-controlled embeds from trusted SAP video
// hosts. Authors do NOT supply user input here; iframes come from tutorial
// markdown checked into the sap-tutorials GitHub org. Re-introduces what
// #140 (sanitize-html migration) intentionally stripped — narrowly, with
// hostname enforcement that the previous regex sanitizer could not express.
//
// THREE PLACES MUST BE UPDATED TOGETHER when extending the allowlist:
//   1. This constant
//   2. approuter/xs-app.json — frame-src directive
//   3. docs/developers/reference/iframe-allowlist.md — host table
//
// scripts/lint-rules/iframe-non-allowlisted-host.ts auto-updates because
// it imports this constant.
export const ALLOWED_IFRAME_HOSTNAMES = [
  'www.youtube.com',
  'youtube.com',
  'youtu.be',
  'microlearning.opensap.com',
  'sapvideo.cfapps.eu10-004.hana.ondemand.com',
  'player.vimeo.com',
  'vimeo.com',
] as const

// Author placeholder pseudo-tags appear in tutorial markdown as freeform
// tokens like <your_title_id>, <YOUR_SYSTEMS_ID>, <PATH_PREFIX_of_default>.
// They're not real HTML elements — browsers render them as inline-transparent
// text (catalog scan: ~98 bare-prose occurrences across 1397 tutorials).
// sanitize-html would strip them since they aren't on the allowlist, which
// is a rendering regression. Strategy: pre-escape any tag-like token whose
// name is NOT a known HTML element, before sanitize-html parses the line.
// After sanitization, the `&lt;...&gt;` survives as a literal that browsers
// render exactly like the original `<...>` would have.
const KNOWN_HTML_TAGS = new Set([
  // Anything we might want to act on (allowlisted or denylisted) goes here.
  // Tags absent from this set are treated as author pseudo-tags and escaped.
  ...['a', 'abbr', 'b', 'blockquote', 'br', 'code', 'dd', 'del', 'details',
    'div', 'dl', 'dt', 'em', 'figcaption', 'figure',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr',
    'i', 'img', 'ins', 'kbd', 'li', 'mark', 'ol', 'p', 'pre',
    'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'summary', 'sup',
    'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr',
    'u', 'ul', 'var'],
  // Dangerous tags must also be in the set so sanitize-html sees them and
  // strips them — escaping them as `&lt;script&gt;` would leak the source
  // as visible text, which is the bug #135 / pre-#140 sanitizer had.
  ...['script', 'iframe', 'object', 'embed', 'applet',
    'form', 'input', 'textarea', 'button', 'select',
    'link', 'meta', 'base', 'svg', 'math',
    'foreignobject', 'animate', 'animatetransform', 'set',
    'style', 'video', 'audio', 'picture', 'source', 'track',
    'frame', 'frameset', 'noframes', 'portal',
    'noscript', 'option'],
])

// Markdown autolinks `<https://example.com>` / `<mailto:a@b.com>` look like
// HTML tags to sanitize-html, which would strip them as unknown elements.
// Goldmark's CommonMark parser recognizes them natively if they survive to
// the markdown layer. Strategy: extract autolinks before sanitize-html sees
// them, replace with an opaque placeholder, restore afterwards.
const AUTOLINK_RE = /<([a-zA-Z][a-zA-Z0-9+.-]*:[^\s<>]+)>/g
const AUTOLINK_TOKEN = 'AUTOLINK'

// Inline code spans (`...`, ``...``) are literal: the backticks already stop
// the content from being HTML, and Goldmark renders the span as `<code>`,
// HTML-escaping whatever is inside. If we pseudo-tag-escape a `<MyApp />`
// inside a span to `&lt;MyApp /&gt;`, Goldmark then escapes the `&` again and
// the page shows the literal text `&lt;MyApp /&gt;` (#2362). So we stash code
// spans aside BEFORE pseudo-tag/sanitize processing and restore them verbatim
// at the very end. CommonMark code-span rule: a run of N backticks opens the
// span and the next run of exactly N backticks closes it; `\1` + the trailing
// (?!`) enforces the exact-length match. Scanned left-to-right so the earliest
// span wins, matching CommonMark. The token has leading/trailing spaces like
// AUTOLINK so it reads as plain text to sanitize-html.
const CODE_SPAN_RE = /(`+)([\s\S]+?)\1(?!`)/g
const CODE_SPAN_TOKEN = 'CODESPAN'

// Hugo shortcodes (`{{< ... >}}` and `{{% ... %}}`) contain `<` and `>`
// delimiters (`{{< tut-ui ... >}}` has a space after `<`, so htmlparser2 treats
// it as literal text and sanitize-html entity-escapes `{{<` to `{{&lt;` whenever
// any other tag-like token on the same line triggers sanitizeLine). Stashing
// shortcodes before sanitize-html runs preserves them intact for Hugo.
// Requiring `[^<>]*` guarantees no HTML tag (`<script>`, etc.) can hide inside
// a stashed shortcode token; directive param values already escape `<`/`>` via
// escapeShortcodeParam.
const SHORTCODE_RE = /\{\{<[^<>]*>\}\}|\{\{%[^<>]*%\}\}/g
const SHORTCODE_TOKEN = 'HUGOSHORTCODE'


// Pre-escape any tag-like token whose name is unknown (= author placeholder).
// `<your_id>`, `<your_id attr="x">`, `</your_id>`, `<saml:NameID>` all get
// fully entity-escaped so sanitize-html doesn't drop them and any author-
// supplied attributes render as literal text (cannot be interpreted as HTML).
//
// Pseudo-tag names are loosely defined to catch `<saml:NameID>`, `<file.ext>`,
// XML-namespace-prefixed names, etc. — anything that looks like a tag but
// isn't a known HTML element.
//
// We use sentinel tokens (__SANITIZE_HTML_LT__ / __SANITIZE_HTML_GT__) instead
// of `&lt;`/`&gt;` so the post-sanitize `&gt;` decode pass below can
// distinguish "stray bare `>` that sanitize-html escaped" from "pseudo-tag
// close that we escaped on purpose." The sentinels are converted back to
// entities at the very end. Verified absent from the 1397-tutorial catalog.
const PSEUDO_LT = '__SANITIZE_HTML_LT__'
const PSEUDO_GT = '__SANITIZE_HTML_GT__'
const PSEUDO_TAG_RE = /<\/?[a-zA-Z][a-zA-Z0-9_:.-]*(?:\s[^>]*)?>/g
function escapePseudoTags(line: string): string {
  return line.replace(PSEUDO_TAG_RE, (match) => {
    const m = match.match(/^<\/?([a-zA-Z][a-zA-Z0-9_:.-]*)/)
    if (!m) return match
    const name = m[1].toLowerCase()
    if (KNOWN_HTML_TAGS.has(name)) return match
    // Pseudo-tag: replace `<` and `>` with sentinels so the post-sanitize
    // `&gt;` decoder can't confuse our intentional encoding with bare-text
    // entity-escaping.
    return match.replace(/</g, PSEUDO_LT).replace(/>/g, PSEUDO_GT)
  })
}

const ALLOWED_TAGS = [...SEMANTIC_TAGS, 'iframe', 'video', 'source', 'track']

const ALLOWED_ATTRS: Record<string, Array<string | { name: string; multiple?: boolean; values?: string[] }>> = {
  // Common attributes on every allowed tag. Wildcard `data-*` / `aria-*`
  // is required by Hugo shortcodes (data-tutorial-step etc.) and a11y.
  '*': ['class', 'id', 'title', 'lang', 'dir', 'data-*', 'aria-*'],
  a: ['href', 'name', 'target', 'rel'],
  img: ['src', 'alt', 'width', 'height', 'loading'],
  th: ['colspan', 'rowspan', 'scope'],
  td: ['colspan', 'rowspan'],
  details: ['open'],
  ol: ['start', 'reversed', 'type'],
  table: ['summary'],
  abbr: ['title'],
  iframe: ['src', 'width', 'height', 'frameborder', 'allow', 'allowfullscreen', 'title', 'loading', 'referrerpolicy'],
  video: ['controls', 'width', 'height', 'poster', 'preload', 'loop', 'muted', 'playsinline', 'src'],
  source: ['src', 'type'],
  track: ['kind', 'src', 'srclang', 'label', 'default'],
}

// Explicit URI-scheme allowlist replaces the scheme blocklist that issue
// #135 added (javascript:|data:|vbscript:|blob:). An allowlist is strictly
// safer: any future dangerous scheme is blocked by default.
const ALLOWED_SCHEMES = ['http', 'https', 'mailto']

// Raster image MIME types accepted inside `data:` URLs when the caller
// opts into `allowDataUrls: true` (preview-only). `image/svg+xml` is
// deliberately excluded — SVG can carry `<script>` / `onload=` even when
// carried in a data URL, so allowing it would re-open the XSS surface
// #135 closed. Author-committed .svg files still work fine on the
// published site because they're served with proper HTTP transport, not
// inlined into markdown.
const ALLOWED_DATA_IMAGE_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
])

// `data:<mime>;base64,<payload>` — capture the MIME type so we can vet
// it against the allowlist above. Case-insensitive match; MIME comparison
// is done in lower-case.
const DATA_URL_MIME_RE = /^data:([a-z0-9+.\-]+\/[a-z0-9+.\-]+)(?:;[^,]*)?,/i

export interface StripDangerousHtmlOptions {
  /**
   * Permit `data:` URLs in `<img src>` for raster image MIME types
   * (`image/png`, `image/jpeg`, `image/gif`, `image/webp`). Off by
   * default; production publish + Hugo build stay on the current allowlist
   * so published content can't embed data URLs. Opt-in exists for the
   * VSCode author-preview endpoint (`srv-qa/preview-renderer.js`), where
   * authors post markdown with base64-inlined screenshots and expect them
   * to render. SVG data URLs stay blocked in every path.
   */
  allowDataUrls?: boolean
}

function buildSanitizeOpts(options: StripDangerousHtmlOptions = {}): sanitizeHtml.IOptions {
  const { allowDataUrls = false } = options
  // Base allowlist stays http/https/mailto for every tag. When data URLs
  // are enabled, ONLY <img> gets the additional `data` scheme — via
  // allowedSchemesByTag, which overrides allowedSchemes per tag. Adding
  // `data` to the global allowedSchemes would also permit
  // `<a href="data:text/html,...">` (phishing) and other attribute
  // vectors; scoping to <img> keeps the surface minimal. The <img>
  // transformTags hook further narrows to the raster MIME allowlist.
  const allowedSchemesByTag: Record<string, string[]> = allowDataUrls
    ? { img: [...ALLOWED_SCHEMES, 'data'] }
    : {}

  return {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: ALLOWED_ATTRS,
    allowedSchemes: ALLOWED_SCHEMES,
    allowedSchemesByTag,
    // No protocol-relative URLs (//evil.example/x.js).
    allowProtocolRelative: false,
    allowedIframeHostnames: [...ALLOWED_IFRAME_HOSTNAMES],
    allowedIframeRelativeUrls: false,
    // Strip the tag, keep the inner text (matches the previous regex's
    // behaviour for safe-but-unknown tags).
    disallowedTagsMode: 'discard',
    // For these tags, BOTH the tag and the inner content are dropped.
    // Prior regex left script/style content as visible text (silly: it can't
    // execute, but it leaks the payload). sanitize-html's default is the
    // strict behaviour — adopt it for genuinely dangerous tags. Exclude
    // `option` and `noscript` from this list: `<option list>` appears in one
    // catalog tutorial as plain text inside backticks (`hdbinst [<option list>]`)
    // and dropping the inner content corrupts the example. Both are inert
    // outside their parent elements (`<select>` / non-JS environments) and
    // sanitize-html still strips them since they aren't on the allowlist.
    nonTextTags: ['script', 'style', 'textarea'],
    allowedSchemesAppliedToAttributes: ['href', 'src', 'cite'],
    parser: {
      // Default lower-case tag names so nonTextTags matches `<SCRIPT>` etc.
      // Pseudo-tag preservation happens BEFORE we hit the parser via
      // escapePseudoTags(), so this doesn't impact author placeholders.
      lowerCaseAttributeNames: false,
    },
    transformTags: {
      // When data URLs are enabled, gate each `<img>` on the MIME allowlist
      // above. Non-data src (http/https) short-circuits through unchanged;
      // sanitize-html's own scheme check handles those. When data URLs are
      // NOT enabled, no img hook is registered and sanitize-html strips
      // any data URL at the scheme stage as before.
      ...(allowDataUrls
        ? {
            img: (tagName: string, attribs: Record<string, string>) => {
              const src = attribs.src
              if (!src || !src.toLowerCase().startsWith('data:')) {
                return { tagName, attribs }
              }
              const m = src.match(DATA_URL_MIME_RE)
              if (!m) {
                // Malformed data URL — drop the img entirely rather than
                // leave a broken tag.
                return { tagName: '', attribs: {} }
              }
              const mime = m[1].toLowerCase()
              if (!ALLOWED_DATA_IMAGE_MIME.has(mime)) {
                // SVG data URL or any other non-raster MIME — drop.
                return { tagName: '', attribs: {} }
              }
              return { tagName, attribs }
            },
          }
        : {}),
      iframe: (tagName: string, attribs: Record<string, string>) => {
        // Validate iframe src before sanitize-html processes it.
        // This ensures iframes from off-allowlist hosts or with dangerous
        // schemes are completely removed (not left as empty shells).
        // We return `{ tagName: '', attribs: {} }` to tell sanitize-html
        // to remove the tag entirely.
        const src = attribs.src
        if (!src) {
          // No src at all — drop the iframe.
          return { tagName: '', attribs: {} }
        }

        try {
          // Parse the URL to check the hostname. For relative URLs (e.g.,
          // `/api/foo`), the URL constructor throws, which we catch below.
          const parsed = new URL(src)
          const isAllowedHost = (ALLOWED_IFRAME_HOSTNAMES as readonly string[]).includes(parsed.hostname)
          if (!isAllowedHost || parsed.protocol !== 'https:' || parsed.username || parsed.password) {
            // data-src is not covered by sanitize-html's src scheme checks.
            // Validate transport before moving the URL into that attribute.
            return { tagName: '', attribs: {} }
          }
          // Host is allowlisted, proceed — but defer the load. Video embeds
          // inside collapsed steps (step 2+ start `hidden` = display:none) load
          // their iframe at 0×0, so YouTube (and other providers) pick a
          // low-res poster keyed to that zero size and never upgrade when the
          // step expands (#2362-adjacent). Move `src` → `data-src` and mark the
          // iframe; tutorial.ts swaps it back to `src` when the step body
          // becomes visible, so the iframe sizes correctly and the provider
          // serves a full-resolution poster. Also avoids eagerly loading every
          // buried video on page load. The intro video (partials/tutorial-video
          // .html) is a separate, always-visible template and is untouched.
          const { src: validatedSrc, ...rest } = attribs
          const existingClass = rest.class ? `${rest.class} lazy-embed` : 'lazy-embed'
          return {
            tagName,
            attribs: { ...rest, class: existingClass, 'data-src': validatedSrc },
          }
        } catch (e) {
          // Relative URLs or malformed URLs fail to parse.
          // allowedIframeRelativeUrls: false will strip them, but the
          // empty tag would remain. Drop here to avoid the empty shell.
          return { tagName: '', attribs: {} }
        }
      },
    },
  }
}

// Default (production) options — data URLs blocked. Preserved as a module
// constant so the hot path avoids re-building the options object per call.
const SANITIZE_OPTS: sanitizeHtml.IOptions = buildSanitizeOpts()
const SANITIZE_OPTS_ALLOW_DATA: sanitizeHtml.IOptions = buildSanitizeOpts({ allowDataUrls: true })

// Cheap pre-check: if a fragment has no HTML tag start, skip the parser.
// Incomplete tags must also be parsed so they cannot join a later code fence
// into executable HTML. This preserves
// bare `<` / `>` in plain markdown text (e.g. `if x < 5`, `<TODAY() in
// table cells, `<NVARCHAR(100)>` SQL types in code-like prose) which
// sanitize-html would otherwise entity-encode or mangle.
const TAG_LIKE_RE = /<\/?[a-zA-Z]/

export function stripDangerousHtml(content: string, options: StripDangerousHtmlOptions = {}): string {
  const allowDataUrls = Boolean(options.allowDataUrls)
  const opts = allowDataUrls ? SANITIZE_OPTS_ALLOW_DATA : SANITIZE_OPTS
  const lines = content.split('\n')
  // Backticks inside raw HTML blocks are NOT Markdown code spans/fences, and
  // malformed fence openers (e.g. backtick fences whose info string contains
  // another backtick, or >3-space indentation) are NOT CommonMark code fences.
  // Derive both raw HTML block ranges and fenced code block ranges from one
  // CommonMark parse so the sanitizer and downstream renderer cannot disagree.
  const htmlBlocks = new Map<number, number>()
  const codeFences = new Map<number, number>()
  for (const token of MARKDOWN.parse(content, {})) {
    if (!token.map) continue
    if (token.type === 'html_block') htmlBlocks.set(token.map[0], token.map[1])
    else if (token.type === 'fence') codeFences.set(token.map[0], token.map[1])
  }
  const result: string[] = []
  let fragment: string[] = []
  const flush = () => {
    if (fragment.length) result.push(sanitizeLine(fragment.join('\n'), opts, true, allowDataUrls))
    fragment = []
  }

  for (let index = 0; index < lines.length; index++) {
    const htmlEnd = htmlBlocks.get(index)
    if (htmlEnd !== undefined) {
      flush()
      result.push(sanitizeLine(lines.slice(index, htmlEnd).join('\n'), opts, false, allowDataUrls))
      index = htmlEnd - 1
      continue
    }
    const fenceEnd = codeFences.get(index)
    if (fenceEnd !== undefined) {
      flush()
      result.push(...lines.slice(index, fenceEnd))
      index = fenceEnd - 1
      continue
    }

    fragment.push(lines[index])
  }
  flush()

  return result.join('\n')
}

// Backticks in an HTML attribute are literal HTML, not Markdown code. Track
// quoted tag boundaries so they cannot hide attributes from the sanitizer.
function htmlTagRanges(content: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = []
  let start = -1
  let quote = ''
  for (let index = 0; index < content.length; index++) {
    const char = content[index]
    if (start < 0) {
      if (char === '<' && /^\/?[a-zA-Z]/.test(content.slice(index + 1, index + 3))) start = index
    } else if (quote) {
      if (char === quote) quote = ''
    } else if (char === '"' || char === "'") {
      quote = char
    } else if (char === '>') {
      ranges.push([start, index + 1])
      start = -1
    }
  }
  if (start >= 0) ranges.push([start, content.length])
  return ranges
}

function sanitizeLine(
  line: string,
  opts: sanitizeHtml.IOptions,
  preserveCodeSpans = true,
  allowDataUrls = false,
): string {
  if (!TAG_LIKE_RE.test(line)) return line
  // Caller-supplied placeholder text must never be replaced with protected
  // code/shortcodes after HTML sanitization (especially inside attributes).
  let prefix: string
  do { prefix = `SANITIZE_${randomUUID().replace(/-/g, '')}_` } while (line.includes(prefix))
  const codeToken = prefix + CODE_SPAN_TOKEN
  const shortcodeToken = prefix + SHORTCODE_TOKEN
  const autolinkToken = prefix + AUTOLINK_TOKEN
  const tags = preserveCodeSpans ? htmlTagRanges(line) : []
  let tagIndex = 0
  // Stash inline code spans FIRST — their content is literal and must not be
  // pseudo-tag-escaped (#2362). Must precede shortcode/autolink extraction so
  // a `<url>` or `{{< ... >}}` inside a span isn't touched.
  const codeSpans: string[] = []
  let working = preserveCodeSpans ? line.replace(CODE_SPAN_RE, (match, _fence, _body, offset: number) => {
    while (tags[tagIndex] && tags[tagIndex][1] <= offset) tagIndex++
    if (tags[tagIndex] && tags[tagIndex][0] <= offset) return match
    codeSpans.push(match)
    return ` ${codeToken}${codeSpans.length - 1} `
  }) : line
  // Stash Hugo shortcodes (`{{< ... >}}` / `{{% ... %}}`) so sanitize-html
  // never entity-escapes `{{<` to `{{&lt;` when another tag or `<repo>` on
  // the same line triggers sanitization.
  const shortcodes: string[] = []
  working = working.replace(SHORTCODE_RE, (match) => {
    shortcodes.push(match)
    return ` ${shortcodeToken}${shortcodes.length - 1} `
  })
  // Pull markdown autolinks aside before sanitize-html sees them.
  const autolinks: string[] = []
  const stashed = working.replace(AUTOLINK_RE, (_match, url: string) => {
    autolinks.push(url)
    return ` ${autolinkToken}${autolinks.length - 1} `
  })
  if (!TAG_LIKE_RE.test(stashed)) return line
  const escaped = escapePseudoTags(stashed)
  let sanitized: string | undefined
  // Delegate to native sanitizeTutorialHtml unless:
  //   1. We are inside a CommonMark raw HTML block (preserveCodeSpans=false) that
  //      contains literal backticks (which must NOT shield `<script>` tags), OR
  //   2. An `<iframe>` tag carries an author-supplied `data-src` attribute
  //      (ensuring `sanitize-html`'s transformTags overwrites `data-src` cleanly
  //      instead of emitting duplicate `data-src` attributes).
  const hasIframeDataSrc = /<iframe\b[^>]*\bdata-src\s*=/i.test(escaped)
  const native = (!hasIframeDataSrc && (preserveCodeSpans || !escaped.includes('`')))
    ? getNativeHtmlSanitizer()
    : null
  if (native) {
    try {
      const res = native.sanitizeTutorialHtml(escaped, {
        allowedIframeHostnames: [...ALLOWED_IFRAME_HOSTNAMES],
        allowDataUrls,
        lazyEmbedIframes: true,
      })
      if (typeof res === 'string') sanitized = res
    } catch {
      // Fall back seamlessly to sanitize-html on native failure
    }
  }
  if (sanitized === undefined) {
    sanitized = sanitizeHtml(escaped, opts)
  }
  // Restore autolinks. Goldmark will render `<https://...>` as a link.
  sanitized = sanitized.replace(new RegExp(` ${autolinkToken}(\\d+) `, 'g'), (_match, idx: string) => {
    return `<${autolinks[Number(idx)]}>`
  })
  // sanitize-html entity-escapes ALL bare `>` characters in text content
  // (it normalises HTML, where stray `>` is technically invalid). Markdown
  // doesn't have that requirement: `>` at the start of a line means
  // blockquote, and bare `>` mid-prose is just text. Decode `&gt;` back to
  // `>` to preserve markdown semantics. Pseudo-tag encoding used a sentinel
  // that we now convert to real entities, so the &gt; decode here can't
  // mangle them.
  sanitized = sanitized.replace(/&gt;/g, '>')
  // Convert pseudo-tag sentinels to their entity form for final output.
  sanitized = sanitized.split(PSEUDO_LT).join('&lt;').split(PSEUDO_GT).join('&gt;')
  // Restore Hugo shortcodes verbatim.
  sanitized = sanitized.replace(new RegExp(` ${shortcodeToken}(\\d+) `, 'g'), (_match, idx: string) => {
    return shortcodes[Number(idx)]
  })
  // Restore code spans verbatim — their raw backtick source reaches Goldmark,
  // which renders the `<code>` and does its own (single) HTML-escape (#2362).
  sanitized = sanitized.replace(new RegExp(` ${codeToken}(\\d+) `, 'g'), (_match, idx: string) => {
    return codeSpans[Number(idx)]
  })
  return sanitized
}
