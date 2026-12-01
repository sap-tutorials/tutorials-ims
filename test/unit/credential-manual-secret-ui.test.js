import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

function controller() {
  const controls = [], toast = vi.fn(); let definition;
  class Control {
    constructor(options) { this.options = options; controls.push(this); }
    addStyleClass() { return this; }
    open() {} close() {} destroy() {}
  }
  const dependencies = {
    'sap/ui/core/mvc/Controller': { extend: (_name, methods) => { definition = methods; return methods; } },
    'sap/m/MessageToast': { show: toast },
  };
  runInNewContext(readFileSync('app/admin/secrets/webapp/controller/Secrets.controller.js', 'utf8'), {
    sap: { ui: { define: (names, factory) => factory(...names.map(name => dependencies[name] ?? Control)) } },
  });
  const data = { ID: 'fixture-secret', lastRotatedAt: '2026-11-01T00:00:00.000Z' }, setProperty = vi.fn((path, value) => { data[path.slice(1)] = value; });
  const instance = { ...definition, getView: () => ({ getModel: () => ({ getData: () => data, setProperty }) }),
    _invokeBoundAction: vi.fn(async () => ({ written: true, lastRotatedAt: null })) };
  return { instance, data, setProperty, toast, controls };
}

describe('manual secret save is not coordinated rotation', () => {
  it.each(['manual', 'vendor-paste'])('%s save preserves the displayed verified timestamp and uses store-only success wording', async flow => {
    const h = controller(); let save;
    h.instance._openSetValueDialog = callback => { save = callback('fixture-private-value'); };
    if (flow === 'manual') h.instance.onSetValue();
    else {
      h.instance._showVendorRotationGuidance('https://docs.example.test', 'fixture-secret');
      const dialog = h.controls.find(control => control.options?.title === 'Vendor-side Rotation');
      dialog.options.beginButton.options.press();
    }
    await save;
    expect(h.instance._invokeBoundAction).toHaveBeenCalledWith('fixture-secret', 'setSecretValue', { value: 'fixture-private-value' });
    expect(h.setProperty).not.toHaveBeenCalled(); expect(h.data.lastRotatedAt).toBe('2026-11-01T00:00:00.000Z');
    expect(h.toast).toHaveBeenCalledWith('Value saved to Credential Store.');
  });
  it('keeps the value masked and explains the limited scope before saving', () => {
    const h = controller(); h.instance._openSetValueDialog(vi.fn());
    expect(h.controls.some(control => control.options?.type === 'Password')).toBe(true);
    expect(h.controls.some(control => control.options?.text?.includes('Credential Store only'))).toBe(true);
    expect(h.controls.some(control => control.options?.text?.includes('does not complete coordinated rotation'))).toBe(true);
  });
});
