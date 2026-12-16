import { describe, it, expect } from 'vitest'
import { parseFocusParam } from '../focus-param'

describe('parseFocusParam', () => {
  it('parses legacy bare tutorial/concept slugs', () => {
    expect(parseFocusParam('?focus=cap-handlers')).toBe('cap-handlers')
    expect(parseFocusParam('?foo=1&focus=CAP-Handlers')).toBe('cap-handlers')
  })

  it('parses typed <short>:<slug> node IDs (#3497)', () => {
    expect(parseFocusParam('?focus=c:cap')).toBe('c:cap')
    expect(parseFocusParam('?focus=t:cap-setup')).toBe('t:cap-setup')
    expect(parseFocusParam('?focus=tes:te26-ad100')).toBe('tes:te26-ad100')
  })

  it('rejects absent, unknown-prefix, or malformed values', () => {
    expect(parseFocusParam('')).toBeNull()
    expect(parseFocusParam('?focus=')).toBeNull()
    expect(parseFocusParam('?focus=zz:invalid')).toBeNull()
    expect(parseFocusParam('?focus=../etc/passwd')).toBeNull()
    expect(parseFocusParam('?focus=has%20spaces')).toBeNull()
  })
})
