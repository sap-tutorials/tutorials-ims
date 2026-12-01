import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

afterEach(() => vi.useRealTimers());
function ui({ empty = false } = {}) {
  const controls = []; let handlers, progress = 0;
  const target = '11111111-1111-4111-8111-111111111111', ID = '22222222-2222-4222-8222-222222222222';
  class Control {
    constructor(options) { this.options = options; controls.push(this); }
    getSelectedKey() { return this.options.items[0].options.key; }
    setText(text) { this.options.text = text; }
    open() {} close() {} destroy() { this.destroyed = true; }
  }
  const box = { error: vi.fn(), information: vi.fn() };
  const fetcher = vi.fn(async (url, options = {}) => {
    const json = url.startsWith('/admin/ServiceKeyRotationTargets') ? { value: empty ? [] : [{ ID: target, environment: 'dev', serviceName: 'fixture', keyName: 'original' }] }
      : url === '/admin/requestServiceKeyRotation' ? { ID, status: 'QUEUED' }
      : url.startsWith('/admin/ServiceKeyRotationJobs(') ? { ID, status: ++progress === 1 ? 'QUEUED' : 'CUTOVER_VERIFIED' } : {};
    return { ok: true, headers: { get: () => 'fixture-csrf' }, json: async () => json };
  });
  runInNewContext(readFileSync('app/admin/operations/webapp/ext/ServiceKeyActions.js', 'utf8'), {
    sap: { ui: { define: (names, factory) => { handlers = factory(...names.map(name => name === 'sap/m/MessageBox' ? box : Control)); } } },
    fetch: fetcher, setTimeout, clearTimeout, Date,
  });
  return { controls, handlers, fetcher, box, target, ID };
}
describe('Admin service-key job UI', () => {
  it('requests only a registered target ID, monitors public status and leaves retirement separate', async () => {
    vi.useFakeTimers(); const h = ui(); await h.handlers.onStart();
    const start = h.controls.find(control => control.options.title === 'Start BTP service-key rotation');
    await start.options.beginButton.options.press(); await vi.advanceTimersByTimeAsync(2000);
    const post = h.fetcher.mock.calls.find(([url]) => url === '/admin/requestServiceKeyRotation');
    expect(JSON.parse(post[1].body)).toEqual({ targetId: h.target }); expect(post[1].headers['x-csrf-token']).toBe('fixture-csrf');
    expect(h.controls.some(control => control.options.text?.includes('Original key retained; retirement requires separate approval'))).toBe(true);
    expect(h.fetcher.mock.calls.every(([url]) => url.startsWith('/admin/'))).toBe(true);
  });
  it('does not pretend a missing worker/target registration is executable', async () => {
    const h = ui({ empty: true }); await h.handlers.onStart();
    expect(h.box.information).toHaveBeenCalled(); expect(h.fetcher.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false);
  });
  it('keeps the shell route, generated route override and Operations target aligned', () => {
    const shell = JSON.parse(readFileSync('app/admin-shell/webapp/manifest.json', 'utf8'));
    const operations = JSON.parse(readFileSync('app/admin/operations/webapp/manifest.json', 'utf8'));
    const nav = JSON.parse(readFileSync('app/admin-shell/webapp/model/navigation.json', 'utf8'));
    expect(shell['sap.ui5'].routing.routes.find(route => route.name === 'serviceKeyRotation').target[0].name).toBe('operationsTarget');
    expect(operations['sap.ui5'].routing.targets.ServiceKeyRotationJobsList.options.settings.contextPath).toBe('/ServiceKeyRotationJobs');
    expect(nav.groups.flatMap(group => group.items ?? []).find(item => item.key === 'serviceKeyRotation').requiredScope).toBe('Admin');
    expect(readFileSync('app/admin-shell/scripts/admin-shell-overrides.js', 'utf8')).toContain("name: 'serviceKeyRotation'");
  });
});
