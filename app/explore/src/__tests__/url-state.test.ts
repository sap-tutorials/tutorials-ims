import { describe, it, expect } from 'vitest'
import { buildUrlSearch, readUrlState } from '../lib/url-state'

describe('url-state (#3497)', () => {
  it('reads focus, cluster, lens, path, view, and color query params', () => {
    const state = readUrlState(
      '?lens=naming-portfolio&cluster=cap&focus=c:cap&path=t:a,t:b&view=table&color=coverage',
    )
    expect(state).toEqual({
      lens: 'naming-portfolio',
      cluster: 'cap',
      focus: 'c:cap',
      pathFrom: 't:a',
      pathTo: 't:b',
      view: 'table',
      color: 'coverage',
    })
  })

  it('ignores invalid query params cleanly', () => {
    const state = readUrlState('?lens=nonexistent&view=vr&color=rainbow&path=same,same&cluster=BAD!')
    expect(state).toEqual({
      focus: null,
      cluster: null,
      lens: null,
      pathFrom: null,
      pathTo: null,
      view: null,
      color: null,
    })
  })

  it('serializes compact clean query string omitting defaults', () => {
    expect(buildUrlSearch({ lens: 'topic-galaxies', view: 'galaxies', color: 'type' })).toBe('')
    expect(
      buildUrlSearch({
        lens: 'core-learning',
        cluster: 'cap',
        focus: 'c:cap',
        pathFrom: 't:a',
        pathTo: 't:b',
        view: 'table',
        color: 'rank',
      }),
    ).toBe('?lens=core-learning&cluster=cap&focus=c%3Acap&path=t%3Aa%2Ct%3Ab&view=table&color=rank')
  })
})
