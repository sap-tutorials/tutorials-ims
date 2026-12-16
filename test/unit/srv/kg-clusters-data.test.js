// test/unit/srv/kg-clusters-data.test.js
//
// Unit test for buildClustersDataPayload.
// Mocks build-topics-gallery.js so no DB or CAP boot is needed.
//
// Asserts:
//   - One super-node per cluster (id = 'c:<slug>', type='cluster')
//   - node.size = memberCount of the cluster
//   - Inter-cluster edges are DEDUPED (hana↔cap pair appears exactly once)
//   - edge.weight matches the peer weight from the gallery mock
//
// Issue: topics-discovery SDD Task 8

import { describe, it, expect, vi } from 'vitest';
import { buildClustersDataPayload } from '../../../srv/lib/kg-clusters-data.js';

vi.mock('../../../srv/lib/build-topics-gallery.js', () => ({
  buildTopicsGalleryPayload: vi.fn(async () => ({
    gallery: [
      { slug: 'hana', label: 'HANA', memberCount: 10, tutorialCount: 5, topConcepts: [] },
      { slug: 'cap', label: 'CAP', memberCount: 8, tutorialCount: 4, topConcepts: [] },
    ],
    clusters: {
      hana: { slug: 'hana', label: 'HANA', memberCount: 10, tutorialCount: 5, peers: [{ slug: 'cap', label: 'CAP', weight: 3 }], concepts: [] },
      cap:  { slug: 'cap',  label: 'CAP',  memberCount: 8,  tutorialCount: 4, peers: [{ slug: 'hana', label: 'HANA', weight: 3 }], concepts: [] },
    },
    buildAt: 'now', error: null,
  })),
}));

describe('buildClustersDataPayload', () => {
  it('emits one super-node per cluster and deduped inter-cluster edges', async () => {
    const { nodes, edges } = await buildClustersDataPayload({});
    expect(nodes.map((n) => n.id).sort()).toEqual(['c:cap', 'c:hana']);
    expect(nodes.find((n) => n.id === 'c:hana').size).toBe(10);
    // hana<->cap appears once, not twice
    expect(edges).toHaveLength(1);
    expect(edges[0].weight).toBe(3);
  });

  it('node type is cluster', async () => {
    const { nodes } = await buildClustersDataPayload({});
    expect(nodes.every((n) => n.type === 'cluster')).toBe(true);
  });

  it('edge uses s/o fields matching explore-data convention', async () => {
    const { edges } = await buildClustersDataPayload({});
    const e = edges[0];
    expect(e).toHaveProperty('s');
    expect(e).toHaveProperty('o');
    expect(e.s).toMatch(/^c:/);
    expect(e.o).toMatch(/^c:/);
  });

  it('generatedAt is an ISO string', async () => {
    const { generatedAt } = await buildClustersDataPayload({});
    expect(typeof generatedAt).toBe('string');
    expect(() => new Date(generatedAt)).not.toThrow();
  });

  it('includes additive rationale, tutorialCount, topConcepts, concepts, and peers (#3497)', async () => {
    const { nodes } = await buildClustersDataPayload({});
    const hana = nodes.find((n) => n.id === 'c:hana');
    expect(hana.tutorialCount).toBe(5);
    expect(typeof hana.rationale).toBe('string');
    expect(Array.isArray(hana.topConcepts)).toBe(true);
    expect(Array.isArray(hana.concepts)).toBe(true);
    expect(Array.isArray(hana.peers)).toBe(true);
    expect(hana.peers[0]).toEqual({ slug: 'cap', label: 'CAP', weight: 3 });
  });

  it('filters out empty/singleton clusters while preserving clusters with live concepts (#3497)', async () => {
    const { buildTopicsGalleryPayload } = await import('../../../srv/lib/build-topics-gallery.js');
    buildTopicsGalleryPayload.mockResolvedValueOnce({
      gallery: [
        { slug: 'hana', label: 'HANA', memberCount: 10, tutorialCount: 5, topConcepts: [] },
        { slug: 'dead-singleton', label: 'Dead Singleton', memberCount: 1, tutorialCount: 0, topConcepts: [] },
        { slug: 'live-concepts-only', label: 'Live Concepts', memberCount: 0, tutorialCount: 0, topConcepts: [] },
      ],
      clusters: {
        hana: {
          slug: 'hana', label: 'HANA', memberCount: 10, tutorialCount: 5,
          peers: [
            { slug: 'dead-singleton', label: 'Dead Singleton', weight: 1 },
            { slug: 'live-concepts-only', label: 'Live Concepts', weight: 4 },
          ],
          concepts: [],
        },
        'dead-singleton': {
          slug: 'dead-singleton', label: 'Dead Singleton', memberCount: 1, tutorialCount: 0,
          peers: [{ slug: 'hana', label: 'HANA', weight: 1 }],
          concepts: [],
        },
        'live-concepts-only': {
          slug: 'live-concepts-only', label: 'Live Concepts', memberCount: 0, tutorialCount: 0,
          peers: [{ slug: 'hana', label: 'HANA', weight: 4 }],
          concepts: [{ slug: 'c1', name: 'C1' }, { slug: 'c2', name: 'C2' }, { slug: 'c3', name: 'C3' }],
        },
      },
      buildAt: 'now', error: null,
    });

    const { nodes, edges } = await buildClustersDataPayload({});
    expect(nodes.map((n) => n.id).sort()).toEqual(['c:hana', 'c:live-concepts-only']);
    expect(nodes.find((n) => n.id === 'c:live-concepts-only').size).toBe(3);
    // Dead singleton pruned from both edges and peer lists
    expect(edges).toEqual([{ s: 'c:hana', o: 'c:live-concepts-only', weight: 4 }]);
    expect(nodes.find((n) => n.id === 'c:hana').peers).toEqual([
      { slug: 'live-concepts-only', label: 'Live Concepts', weight: 4 },
    ]);
  });

  it('keeps boundary clusters with size === 2 (0 tutorials) or tutorialCount === 1 (size === 1) (#3497)', async () => {
    const { buildTopicsGalleryPayload } = await import('../../../srv/lib/build-topics-gallery.js');
    buildTopicsGalleryPayload.mockResolvedValueOnce({
      gallery: [
        { slug: 'two-members-zero-tuts', label: 'Two Members', memberCount: 2, tutorialCount: 0, topConcepts: [] },
        { slug: 'one-member-one-tut', label: 'One Tut', memberCount: 1, tutorialCount: 1, topConcepts: [] },
        { slug: 'one-member-zero-tuts', label: 'Dead', memberCount: 1, tutorialCount: 0, topConcepts: [] },
      ],
      clusters: {
        'two-members-zero-tuts': { slug: 'two-members-zero-tuts', label: 'Two Members', memberCount: 2, tutorialCount: 0, peers: [], concepts: [] },
        'one-member-one-tut': { slug: 'one-member-one-tut', label: 'One Tut', memberCount: 1, tutorialCount: 1, peers: [], concepts: [] },
        'one-member-zero-tuts': { slug: 'one-member-zero-tuts', label: 'Dead', memberCount: 1, tutorialCount: 0, peers: [], concepts: [] },
      },
      buildAt: 'now', error: null,
    });

    const { nodes } = await buildClustersDataPayload({});
    expect(nodes.map((n) => n.slug).sort()).toEqual(['one-member-one-tut', 'two-members-zero-tuts']);
  });
});
