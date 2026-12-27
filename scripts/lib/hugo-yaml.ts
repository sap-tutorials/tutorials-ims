import { Document, Scalar, visit } from 'yaml'

/**
 * [#2023] Serialize a value as Hugo-safe frontmatter YAML.
 *
 * Hugo parses page frontmatter with YAML **1.1** semantics, where the tokens
 * `yes`/`no`/`on`/`off`/`y`/`n`/`true`/`false` (any case) are booleans. The
 * `yaml` npm library defaults to YAML **1.2**, in which only `true`/`false`
 * are booleans and `yes`/`no` are plain strings — so it emits them UNQUOTED.
 * Hugo then silently coerces those bare tokens on read, e.g. a quiz answer
 * option `yes` becomes `true` and `###Match`'s `[x] yes` renders as "true"
 * (see the issue: rules.vr `no`/`yes` shown as `false`/`true`). A
 * `correctAnswer: yes` is flipped to `true` the same way, which also breaks
 * grading.
 *
 * Serializing with `version: '1.1'` makes the writer quote every token that a
 * 1.1 reader would misinterpret, so strings survive the round-trip into Hugo's
 * parser intact. Structure and all other output are unchanged — only ambiguous
 * scalars gain quotes. Use this for anything written to Hugo frontmatter.
 */
export function hugoFrontmatterStringify(value: unknown): string {
  const document = new Document(value, { version: '1.1' })
  let hasUnicodeLineBreak = false
  // YAML 1.1 readers treat these Unicode characters as line breaks, including
  // inside block scalars. Quote affected values/keys before escaping them so
  // Hugo preserves the original text instead of breaking the frontmatter.
  visit(document, {
    Scalar(_key, node) {
      if (typeof node.value === 'string' && /[\u0085\u2028\u2029]/.test(node.value)) {
        node.type = Scalar.QUOTE_DOUBLE
        hasUnicodeLineBreak = true
      }
    },
  })
  // JSON quoting avoids YAML's multiline folding changing whitespace-only
  // lines in Hugo. Keep the original formatting for unaffected documents.
  return document.toString({ doubleQuotedAsJSON: hasUnicodeLineBreak }).replace(/[\u0085\u2028\u2029]/g,
    char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)
}
