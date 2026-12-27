import { describe, it, expect } from 'vitest'
import { parse, stringify } from 'yaml'
import { hugoFrontmatterStringify } from '../lib/hugo-yaml.js'

describe('Hugo YAML 1.1 serialization', () => {
  it.each(['\u0085', '\u2028', '\u2029'])('escapes Unicode line break %j in plain and multiline values', separator => {
    const value = {
      title: `Before${separator}after`,
      prerequisites: `| Agency ID | Select from the ${separator} **F4 help** |\n| Currency | EUR |`,
      nested: [{ text: `Nested${separator}value` }],
    }
    const yaml = hugoFrontmatterStringify(value)
    expect(yaml).not.toContain(separator)
    expect(parse(yaml, { version: '1.1' })).toEqual(value)
  })

  it('quotes and escapes affected mapping keys as well as values', () => {
    const value = { ['Before\u2028after']: 'Unchanged', ordinary: 'Value\u2029tail' }
    const yaml = hugoFrontmatterStringify(value)
    expect(yaml).toContain('"Before\\u2028after":')
    expect(parse(yaml, { version: '1.1' })).toEqual(value)
  })

  it('preserves literal escape text and existing backslashes', () => {
    const value = { text: 'Literal \\u2028, path C:\\temp, actual \u2028 separator' }
    expect(parse(hugoFrontmatterStringify(value), { version: '1.1' })).toEqual(value)
  })

  it('does not change output for unaffected content or YAML 1.1 boolean-like strings', () => {
    const shared = { text: 'same reference' }
    const value = {
      title: 'Ordinary title', prerequisites: 'First line\nSecond line',
      options: ['yes', 'no', 'on', 'off', 'y', 'n', 'true', 'false'],
      enabled: true, count: 3, empty: null, first: shared, second: shared,
    }
    const yaml = hugoFrontmatterStringify(value)
    expect(yaml).toBe(stringify(value, { version: '1.1' }))
    expect(parse(yaml, { version: '1.1' })).toEqual(value)
  })
})
