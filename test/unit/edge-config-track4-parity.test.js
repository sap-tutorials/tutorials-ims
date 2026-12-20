import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { IN_SCOPE_PAGES } from '../../packages/core/page-key-map.js';

const ROOT = path.resolve(import.meta.dirname, '../..');

function parseKeyMap(tomlText) {
  const mapSection = tomlText.split('[blob_routes.key_map]')[1]?.split(/\n\[/)[0] || '';
  const parsed = new Map();
  for (const line of mapSection.split(/\r?\n/)) {
    const m = line.trim().match(/^"([^"]+)"\s*=\s*"([^"]+)"$/);
    if (m) parsed.set(m[1], m[2]);
  }
  return parsed;
}

describe('Track 4 edge & img-cdn config parity (#3533)', () => {
  it('keeps live srv/cap-edge.toml /content/pages/ key_map in sync with HTML IN_SCOPE_PAGES and passes XML/text feeds through to CAP', () => {
    const raw = fs.readFileSync(path.join(ROOT, 'srv/cap-edge.toml'), 'utf-8');
    expect(raw).toContain('path_prefix = "/content/pages/"');
    expect(raw).toContain('passthrough_on_miss = true');

    const parsedEntries = parseKeyMap(raw);
    const htmlPages = IN_SCOPE_PAGES.filter((p) => p.mimeType === 'text/html');
    const nonHtmlPages = IN_SCOPE_PAGES.filter((p) => p.mimeType !== 'text/html');

    expect(parsedEntries.size).toBe(htmlPages.length);
    for (const p of htmlPages) {
      expect(parsedEntries.get(p.route)).toBe(p.key);
    }
    for (const p of nonHtmlPages) {
      expect(parsedEntries.has(p.route)).toBe(false);
    }
  });

  it('approuter-rs.toml enables Phase 2b img-cdn with /content/media-access auth and keeps private channels delegated', () => {
    const raw = fs.readFileSync(path.join(ROOT, 'approuter/approuter-rs.toml'), 'utf-8');
    expect(raw).toContain('"/media-qa"');
    expect(raw).toContain('"/media-prerelease"');
    expect(raw).not.toMatch(/^\s*"\/img-cdn"/m);
    expect(raw).toContain('enabled = true');
    expect(raw).toContain('authorize_destination = "srv-api"');
    expect(raw).toContain('authorize_path = "/content/media-access"');
    expect(raw).toContain('authorize_timeout_ms = 15000');
    expect(raw).toContain('qa = "/media-qa/img-cdn"');
    expect(raw).toContain('prerelease = "/media-prerelease/img-cdn"');
  });

  it('srv/cap-edge.toml enables native Rust [media_access] fast-path against IMS HANA tables', () => {
    const raw = fs.readFileSync(path.join(ROOT, 'srv/cap-edge.toml'), 'utf-8');
    expect(raw).toContain('[media_access]');
    expect(raw).toContain('path = "/content/media-access"');
    expect(raw).toContain('images_table = "COM_SAP_DEVELOPERS_IMS_TUTORIALIMAGES"');
    expect(raw).toContain('tutorials_table = "COM_SAP_DEVELOPERS_IMS_TUTORIALS"');
    expect(raw).toContain('repo_catalog_table = "COM_SAP_DEVELOPERS_IMS_REPOCATALOG"');
  });
});
