import { describe, it, expect } from 'vitest';
import {
  extractTutorialSlugs,
  extractAdvocateSlugs,
} from '../load/lib/slug-parsers.js';

describe('test/load/lib/slug-parsers', () => {
  describe('extractTutorialSlugs', () => {
    it('reads slugs from top-level /build/catalog tutorials array (ignoring flat missions)', () => {
      const catalog = {
        missions: [
          { imsId: 1, slug: 'some-mission', title: 'Mission without tutorials array' },
        ],
        tutorials: [
          { slug: 'abap-create-project', title: 'Create Project' },
          { slug: 'HANA-Cloud-Deploying', title: 'Mixed Case' },
          { slug: 'abap-create-project', title: 'Duplicate' },
          { slug: '   ', title: 'Blank' },
          { title: 'Missing slug' },
        ],
      };

      expect(extractTutorialSlugs(catalog, null)).toEqual([
        'abap-create-project',
        'hana-cloud-deploying',
      ]);
    });

    it('intersects catalog tutorials with /content/hashes to exclude unbaked 404 slugs', () => {
      const catalog = {
        tutorials: [
          { slug: 'abap-create-project' },
          { slug: 'unbaked-sandbox-1' },
          { slug: 'HANA-Cloud-Deploying' },
        ],
      };
      const hashes = {
        'abap-create-project': 'aaa111',
        'hana-cloud-deploying': 'bbb222',
        'concept-something': 'ccc333',
        'page-topics': 'ddd444',
      };

      expect(extractTutorialSlugs(catalog, hashes)).toEqual([
        'abap-create-project',
        'hana-cloud-deploying',
      ]);
    });

    it('falls back to unfiltered catalog slugs when hashes map is empty or unavailable', () => {
      const catalog = {
        tutorials: [{ slug: 'abap-create-project' }],
      };

      expect(extractTutorialSlugs(catalog, undefined)).toEqual(['abap-create-project']);
      expect(extractTutorialSlugs(catalog, {})).toEqual(['abap-create-project']);
    });

    it('returns empty array when catalog payload has no tutorials', () => {
      expect(extractTutorialSlugs(null, null)).toEqual([]);
      expect(extractTutorialSlugs({ missions: [] }, {})).toEqual([]);
    });
  });

  describe('extractAdvocateSlugs', () => {
    it('extracts advocate slugs with photos and excludes hasPhoto === false', () => {
      const payload = {
        advocates: [
          { slug: 'dj-adams', hasPhoto: true },
          { slug: 'no-photo-adv', hasPhoto: false },
          { slug: 'rich-heilman' },
          { slug: 'dj-adams', hasPhoto: true },
          { slug: '' },
        ],
      };

      expect(extractAdvocateSlugs(payload)).toEqual(['dj-adams', 'rich-heilman']);
    });

    it('also accepts a bare array payload', () => {
      expect(extractAdvocateSlugs([{ slug: 'shilpa-shankar', hasPhoto: true }])).toEqual([
        'shilpa-shankar',
      ]);
    });
  });
});
