import { it, expect } from 'vitest';
import {
  _resetPreviewRateLimitForTests, _checkPreviewRateLimitForTests as check,
  _previewRateLimitSizeForTests as size,
} from '../../srv/routes/homepage-preview.js';

it('preview sliding-window state has a hard cardinality cap and keeps live counters', () => {
  _resetPreviewRateLimitForTests();
  for (let i = 0; i < 30; i++) expect(check('first', 0)).toBe(true);
  for (let i = 1; i < 5000; i++) expect(check(`client-${i}`, 0)).toBe(true);
  for (let i = 5000; i < 5100; i++) expect(check(`client-${i}`, 0)).toBe(false);
  expect(size()).toBe(5000);
  expect(check('first', 1)).toBe(false);
  expect(check('new-client', 60_001)).toBe(true);
  expect(size()).toBeLessThanOrEqual(5000);
  _resetPreviewRateLimitForTests();
});
