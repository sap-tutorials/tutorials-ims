import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function controller(settings, rows) {
  let methods;
  let visible = rows;
  class Filter {
    constructor(path, operator, value) {
      this.options = typeof path === 'object' ? path : { path, value };
    }
    matches(row) {
      const o = this.options;
      if (o.filters) return o.filters.some(f => f.matches(row));
      return o.test ? o.test(row[o.path]) : row[o.path] === o.value;
    }
  }
  class Sorter {
    constructor(path, descending) { this.path = path; this.descending = descending; }
  }
  const binding = {
    filter(filters) { visible = rows.filter(row => filters.every(f => f.matches(row))); },
    sort(sorters) {
      visible.sort((a, b) => {
        for (const s of sorters) {
          const result = String(a[s.path] || '').localeCompare(String(b[s.path] || ''));
          if (result) return s.descending ? -result : result;
        }
        return 0;
      });
    }
  };
  vm.runInNewContext(readFileSync(new URL('../../app/admin/secrets/webapp/controller/Secrets.controller.js', import.meta.url), 'utf8'), {
    sap: { ui: { define(deps, factory) {
      methods = factory(...deps.map(dep => ({
        'sap/ui/core/mvc/Controller': { extend: (_, value) => value },
        'sap/ui/model/Filter': Filter,
        'sap/ui/model/FilterOperator': { EQ: 'EQ' },
        'sap/ui/model/Sorter': Sorter
      })[dep] || {}));
    } } }
  });
  methods.getView = () => ({ getModel: () => ({ getData: () => settings,
    setProperty: (path, value) => { settings[path.slice(1)] = value; } }) });
  methods.byId = () => ({ getBinding: () => binding });
  return { methods, visible: () => visible.map(r => r.key) };
}

const rows = [
  { key: 'ZETA', description: 'Build token', kind: 'github-pat', valueStateText: 'Missing', rotationOwner: 'Alice', expiresAt: '2027-01-01' },
  { key: 'ALPHA', description: 'API token', kind: 'other', valueStateText: 'Present', rotationOwner: 'Bob', expiresAt: '2026-12-01' },
  { key: 'BETA', kind: 'github-pat', valueStateText: 'Missing', rotationOwner: 'Bob', expiresAt: '2026-12-01' }
];
const defaults = () => ({ query: '', kind: '', valueState: '', sortBy: 'key', descending: false });

describe('Secrets table controls', () => {
  it('combines case-insensitive metadata search with kind and value filters', () => {
    const settings = { ...defaults(), query: ' TOKEN ', kind: 'github-pat', valueState: 'Missing' };
    const c = controller(settings, rows);
    c.methods.onTableSettingsChange();
    expect(c.visible()).toEqual(['ZETA']);
    settings.query = 'bob';
    c.methods.onTableSettingsChange();
    expect(c.visible()).toEqual(['BETA']);
  });
  it('sorts expiry in both directions with a stable key tie-breaker', () => {
    const settings = { ...defaults(), sortBy: 'expiresAt' };
    const c = controller(settings, rows);
    c.methods.onTableSettingsChange();
    expect(c.visible()).toEqual(['ALPHA', 'BETA', 'ZETA']);
    settings.descending = true;
    c.methods.onTableSettingsChange();
    expect(c.visible()).toEqual(['ZETA', 'ALPHA', 'BETA']);
  });
  it('handles no matches and restores all rows when search is cleared', () => {
    const c = controller(defaults(), rows);
    c.methods.onSearch({ getParameter: () => 'absent' });
    expect(c.visible()).toEqual([]);
    c.methods.onSearch({ getParameter: () => '' });
    expect(c.visible()).toEqual(['ALPHA', 'BETA', 'ZETA']);
  });
});
