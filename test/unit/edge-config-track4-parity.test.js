import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { IN_SCOPE_PAGES, mimeTypeForPageKey } from '../../packages/core/page-key-map.js';

const ROOT = path.resolve(import.meta.dirname, '../..');

function parseTomlQuotedSection(tomlText, header) {
  const escaped = header.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = tomlText.match(new RegExp(`^\\[${escaped}\\]\\r?\\n([\\s\\S]*?)(?=\\r?\\n\\[|(?![\\s\\S]))`, 'm'));
  const section = match ? match[1] : '';
  const parsed = new Map();
  for (const line of section.split(/\r?\n/)) {
    const m = line.trim().match(/^"([^"]+)"\s*=\s*"([^"]+)"$/);
    if (m) parsed.set(m[1], m[2]);
  }
  return parsed;
}

describe('Track 4 edge & img-cdn config parity (#3533)', () => {
  it('keeps live srv/cap-edge.toml /content/pages/ key_map and mime_map in sync with ALL IN_SCOPE_PAGES (HTML + XML/text feeds)', () => {
    const raw = fs.readFileSync(path.join(ROOT, 'srv/cap-edge.toml'), 'utf-8');
    expect(raw).toContain('path_prefix = "/content/pages/"');
    expect(raw).toContain('passthrough_on_miss = true');

    const parsedKeyMap = parseTomlQuotedSection(raw, 'blob_routes.key_map');
    const parsedMimeMap = parseTomlQuotedSection(raw, 'blob_routes.mime_map');
    const nonHtmlPages = IN_SCOPE_PAGES.filter((p) => p.mimeType !== 'text/html');

    expect(parsedKeyMap.size).toBe(IN_SCOPE_PAGES.length);
    for (const p of IN_SCOPE_PAGES) {
      expect(parsedKeyMap.get(p.route)).toBe(p.key);
    }

    expect(parsedMimeMap.size).toBe(nonHtmlPages.length);
    for (const p of nonHtmlPages) {
      expect(parsedMimeMap.get(p.key)).toBe(`${mimeTypeForPageKey(p.key)}; charset=utf-8`);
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
