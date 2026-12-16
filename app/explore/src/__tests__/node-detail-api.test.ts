import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { clearNodeDetailCache, fetchNodeDetail } from '../api/node-detail'

describe('fetchNodeDetail caching semantics (#3497)', () => {
  beforeEach(() => {
    clearNodeDetailCache()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('does NOT cache transient 500 errors so a subsequent retry succeeds', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({ error: 'boom' }) } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ id: 'c:cap', label: 'CAP' }),
      } as Response)

    expect(await fetchNodeDetail('c:cap')).toBeNull()
    const second = await fetchNodeDetail('c:cap')
    expect(second?.label).toBe('CAP')
    // Third call hits cache -> still only 2 network fetches
    expect((await fetchNodeDetail('c:cap'))?.label).toBe('CAP')
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it('caches 404 responses to avoid repeated misses', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce({ ok: false, status: 404, json: async () => ({ error: 'missing' }) } as Response)

    expect(await fetchNodeDetail('c:missing')).toBeNull()
    expect(await fetchNodeDetail('c:missing')).toBeNull()
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })
})
