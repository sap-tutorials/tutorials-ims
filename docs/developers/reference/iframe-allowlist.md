# Tutorial iframe host allowlist

Tutorial markdown can embed `<iframe>` elements from a small set of
SAP-blessed video hosts. The allowlist is enforced at three layers, each
providing defense-in-depth against the other two.

## Enforcement layers

1. **Sanitizer** ([scripts/parsers/sanitize-html.ts](../../../scripts/parsers/sanitize-html.ts))
   strips iframes whose src hostname is not on the list at build time.
2. **CSP** ([approuter/xs-app.json](../../../approuter/xs-app.json))
   makes the browser refuse to render iframes whose src host is not in
   `frame-src` at runtime.
3. **Lint** ([scripts/lint-rules/iframe-non-allowlisted-host.ts](../../../scripts/lint-rules/iframe-non-allowlisted-host.ts))
   warns tutorial authors at PR time before the sanitizer silently strips
   their content.

## Current allowlist

| Host | Rationale |
|---|---|
| `'self'` *(CSP `frame-src` only)* | Same-origin preview iframe (`/homepage-editor-ui/canvas-frame.html`) used by the Visual Homepage & Content Shelves Studio (#3474) for responsive CSS `@media` isolation (`1440px` / `768px` / `375px`). **NOT** added to `ALLOWED_IFRAME_HOSTNAMES` in `scripts/parsers/sanitize-html.ts` — tutorial markdown `<iframe>` embeds remain strictly restricted to the external video hosts below (Layer 1 sanitizer strips any same-origin or unknown `<iframe>` from tutorial markdown at build time). |
| `www.youtube.com` | YouTube embed - the most common video host in the catalog (~129 occurrences). |
| `youtube.com` | YouTube bare-domain form - occasional author variant. |
| `youtu.be` | YouTube short-link form. Browsers evaluate CSP against the original src URL *before* any redirect, so this needs its own entry. |
| `microlearning.opensap.com` | SAP openSAP microlearning embed (~7 occurrences). |
| `sapvideo.cfapps.eu10-004.hana.ondemand.com` | SAP internal video service. |
| `player.vimeo.com` | Vimeo player embed (standard `<iframe>` form). |
| `vimeo.com` | Vimeo bare-domain form — some author embed codes use this origin directly. |

## `<video>` element support

Native `<video src>` elements are supported in tutorial markdown. Because
`default-src 'self'` would otherwise block external media sources, the CSP
also carries a `media-src` directive:

```
media-src 'self' https://raw.githubusercontent.com
```

This allows `<video>` files served from GitHub raw content
(`https://raw.githubusercontent.com`). If a new raw-media host is needed,
add it to `media-src` in `approuter/xs-app.json` and document it here.

## Extending the allowlist

Three files must be updated together:

1. **Sanitizer constant** - [scripts/parsers/sanitize-html.ts](../../../scripts/parsers/sanitize-html.ts),
   the `ALLOWED_IFRAME_HOSTNAMES` array.
2. **CSP `frame-src`** - [approuter/xs-app.json](../../../approuter/xs-app.json),
   line 6 (the single `Content-Security-Policy` value, `frame-src` directive).
3. **This doc page** - the table above.

The lint rule **auto-updates** because it imports `ALLOWED_IFRAME_HOSTNAMES`.

After the three-file change, the next MTA redeploy activates the new
allowlist on DEV/QA/PROD.

## Attribute allowlist

Allowed iframe attributes (defense-in-depth - narrower than HTML5 defaults):

- `src` - host-checked by `allowedIframeHostnames`, scheme-checked by `allowedSchemes`
- `width`, `height` - author-controlled sizing
- `frameborder` - legacy attribute, harmless
- `allow` - feature-policy delegation
- `allowfullscreen` - fullscreen permission flag
- `title` - a11y label
- `loading` - performance hint (`lazy`)
- `referrerpolicy` - privacy attribute

**Deliberately excluded:** `srcdoc` (would allow inline HTML bypassing the
host allowlist), `name` (deprecated), `sandbox` (authors should not relax
our defaults), `on*` event handlers (always stripped by sanitize-html).

## History

- **PR #141** (issue #136, 2025-05-31) - migrated from a regex sanitizer to
  the `sanitize-html` npm package. Iframes were deliberately stripped
  because the regex sanitizer couldn't enforce a hostname allowlist.
  YouTube embeds in ~65 catalog tutorials silently disappeared.
- **PR #560** (2026-06-22) - re-introduced a narrow iframe
  allowlist using `sanitize-html`'s `allowedIframeHostnames` option +
  the matching CSP `frame-src` directive + a lint rule that warns
  authors at PR time. Surfaced when Tom noticed the missing "Video
  Version" embed on `/tutorials/hana-cloud-cap-create-project`.
- **Issue #3474** (2026-12-16) - added `'self'` to CSP `frame-src` in
  `approuter/xs-app.json` so the XSUAA-protected Visual Homepage Editor
  (`/homepage-editor/`) can mount its same-origin responsive preview canvas
  (`/homepage-editor-ui/canvas-frame.html`). Tutorial markdown sanitization
  (`scripts/parsers/sanitize-html.ts` Layer 1) was intentionally NOT widened.
