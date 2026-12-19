import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { IN_SCOPE_PAGES } from '../../packages/core/page-key-map.js';

const ROOT = path.resolve(import.meta.dirname, '../..');

describe('Track 4 edge & img-cdn config parity (#3533)', () => {
  it('keeps srv/cap-edge.pages-route.toml key_map 100% in sync with packages/core/page-key-map.js', () => {
    const raw = fs.readFileSync(path.join(ROOT, 'srv/cap-edge.pages-route.toml'), 'utf-8');
    expect(raw).toContain('passthrough_on_miss = true');
    expect(raw).toContain('path_prefix = "/content/pages/"');

    const mapSection = raw.split('[blob_routes.key_map]')[1] || '';
    const parsedEntries = new Map();
    for (const line of mapSection.split(/\r?\n/)) {
      const m = line.trim().match(/^"([^"]+)"\s*=\s*"([^"]+)"$/);
      if (m) parsedEntries.set(m[1], m[2]);
    }

    const expected = new Map(IN_SCOPE_PAGES.map((p) => [p.route, p.key]));
    expect(parsedEntries.size).toBe(expected.size);
    for (const [route, key] of expected) {
      expect(parsedEntries.get(route)).toBe(key);
    }
  });

  it('approuter-rs.toml delegates private media channels and pre-wires /content/media-access authorization', () => {
    const raw = fs.readFileSync(path.join(ROOT, 'approuter/approuter-rs.toml'), 'utf-8');
    expect(raw).toContain('"/media-qa"');
    expect(raw).toContain('"/media-prerelease"');
    expect(raw).toContain('authorize_destination = "srv-api"');
    expect(raw).toContain('authorize_path = "/content/media-access"');
    expect(raw).toContain('qa = "/media-qa/img-cdn"');
    expect(raw).toContain('prerelease = "/media-prerelease/img-cdn"');
  });
});
