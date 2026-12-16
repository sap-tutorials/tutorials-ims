import { describe, it, expect } from 'vitest'
import { ALL_NODE_TYPES, ALL_PREDICATES } from '../registry'
import {
  colorForNodeType,
  edgeColorForPredicate,
  colorForCluster,
  colorForRank,
  colorForCoverage,
} from '../node-colors'
import type { UserCoverageState } from '../types'

describe('node-colors (Horizon light & dark, #3497)', () => {
  it('provides distinct Horizon light and dark colors for all 19 entity types', () => {
    for (const t of ALL_NODE_TYPES) {
      const light = colorForNodeType(t, 'sap_horizon')
      const dark = colorForNodeType(t, 'sap_horizon_dark')
      expect(light).toMatch(/^#[0-9A-F]{6}$/i)
      expect(dark).toMatch(/^#[0-9A-F]{6}$/i)
      expect(light).not.toBe(dark)
    }
  })

  it('provides varied semantic edge colors across all 21 predicates (no single #999999 collapse)', () => {
    const uniqueLight = new Set(ALL_PREDICATES.map((p) => edgeColorForPredicate(p, 'sap_horizon')))
    expect(uniqueLight.size).toBeGreaterThanOrEqual(12)
  })

  it('colors clusters deterministically and distinguishes rank & learning coverage', () => {
    expect(colorForCluster('cap', 'sap_horizon')).toBe(colorForCluster('cap', 'sap_horizon'))
    expect(colorForRank(0.9, 'sap_horizon')).not.toBe(colorForRank(0.05, 'sap_horizon'))

    const cov: UserCoverageState = {
      probed: true,
      authenticated: true,
      loading: false,
      learned: new Set(['cap']),
      partial: new Set(['cds']),
    }
    const learnedCol = colorForCoverage({ id: 'c:cap', type: 'concept', slug: 'cap', label: 'CAP' }, cov, 'sap_horizon')
    const partialCol = colorForCoverage({ id: 'c:cds', type: 'concept', slug: 'cds', label: 'CDS' }, cov, 'sap_horizon')
    const otherCol = colorForCoverage({ id: 'c:ui5', type: 'concept', slug: 'ui5', label: 'UI5' }, cov, 'sap_horizon')
    expect(learnedCol).not.toBe(partialCol)
    expect(partialCol).not.toBe(otherCol)
  })
})
