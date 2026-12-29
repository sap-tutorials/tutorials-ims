// test/unit/admin-abap-workspace-config.test.js
//
// #3664 — AdminService.AbapWorkspaceConfig viewer + setValue/resetToDefault
// actions and admin-shell tile registration.

import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import cds from '@sap/cds';
import {
  ABAP_WORKSPACE_CONFIG_KEYS,
  getDefaultAbapWorkspaceConfigValue,
  invalidateAbapWorkspaceConfigCache,
} from '../../srv/lib/abap-workspace-config.js';

const NS = 'com.sap.developers.ims';
const project = cds.test('serve', '--project', '.', '--in-memory');
const ADMIN_AUTH = { auth: { username: 'admin', password: 'admin' } };

let db, ImsConfig;
const ALL_KEYS = ABAP_WORKSPACE_CONFIG_KEYS.map((k) => k.key);

async function readIms(key) {
  const row = await db.run(SELECT.one.from(ImsConfig).where({ key }));
  return row ? String(row.value) : null;
}

describe('AdminService.AbapWorkspaceConfig viewer + setValue/resetToDefault (#3664)', () => {
  beforeEach(async () => {
    invalidateAbapWorkspaceConfigCache();
    db = await cds.connect.to('db');
    ({ ImsConfig } = cds.entities(NS));
    await db.run(DELETE.from(ImsConfig).where({ key: { in: ALL_KEYS } }));
  });

  it('READ synthesizes all 10 descriptor keys with defaults when ImsConfig is empty', async () => {
    const res = await project.get('/admin/AbapWorkspaceConfig', ADMIN_AUTH);
    expect(res.status).toBe(200);
    const rows = res.data.value;
    expect(rows.map((r) => r.key).sort()).toEqual([...ALL_KEYS].sort());
    for (const d of ABAP_WORKSPACE_CONFIG_KEYS) {
      const row = rows.find((r) => r.key === d.key);
      const expectedDefault = getDefaultAbapWorkspaceConfigValue(d.key);
      expect(row.isDefault).toBe(true);
      expect(row.rawDbValue).toBeNull();
      expect(row.effectiveValue).toBe(expectedDefault);
      expect(row.defaultValue).toBe(expectedDefault);
      expect(row.valueType).toBe(d.valueType);
    }
  });

  it('setValue upserts a valid override and resetToDefault restores the default', async () => {
    const setRes = await project.post(
      `/admin/AbapWorkspaceConfig(key='abap.workspace.ttlDays')/AdminService.setValue`,
      { value: '14' },
      ADMIN_AUTH,
    );
    expect(setRes.status).toBe(200);
    expect(setRes.data.key).toBe('abap.workspace.ttlDays');
    expect(setRes.data.effectiveValue).toBe('14');
    expect(setRes.data.rawDbValue).toBe('14');
    expect(setRes.data.isDefault).toBe(false);
    expect(await readIms('abap.workspace.ttlDays')).toBe('14');

    const resetRes = await project.post(
      `/admin/AbapWorkspaceConfig(key='abap.workspace.ttlDays')/AdminService.resetToDefault`,
      {},
      ADMIN_AUTH,
    );
    expect(resetRes.status).toBe(200);
    expect(resetRes.data.effectiveValue).toBe('30');
    expect(resetRes.data.rawDbValue).toBeNull();
    expect(resetRes.data.isDefault).toBe(true);
    expect(await readIms('abap.workspace.ttlDays')).toBeNull();
  });

  it('setValue rejects out-of-bounds integer values against abap-cloud-rs hard ceilings', async () => {
    await expect(
      project.post(
        `/admin/AbapWorkspaceConfig(key='abap.workspace.maxFiles')/AdminService.setValue`,
        { value: '99' },
        ADMIN_AUTH,
      ),
    ).rejects.toThrow();
    expect(await readIms('abap.workspace.maxFiles')).toBeNull();
  });

  it('registers the abapWorkspaceConfig Fiori Elements tile in admin-shell', () => {
    const nav = JSON.parse(
      readFileSync(resolve('app/admin-shell/webapp/model/navigation.json'), 'utf8'),
    );
    const runtimeGroup = nav.groups.find((g) => g.key === 'runtimeSettings');
    expect(runtimeGroup).toBeDefined();
    const item = runtimeGroup.items.find((i) => i.key === 'abapWorkspaceConfig');
    expect(item).toEqual({
      key: 'abapWorkspaceConfig',
      title: 'ABAP Sandbox Config',
      requiredScope: 'Admin',
    });

    const appManifest = JSON.parse(
      readFileSync(resolve('app/admin/abapWorkspaceConfig/webapp/manifest.json'), 'utf8'),
    );
    expect(appManifest['sap.app'].id).toBe('sap.tutorials.admin.abapWorkspaceConfig');
    expect(appManifest['sap.ui5'].routing.targets.AbapWorkspaceConfigList.options.settings.contextPath).toBe(
      '/AbapWorkspaceConfig',
    );

    const shellManifest = JSON.parse(
      readFileSync(resolve('app/admin-shell/webapp/manifest.json'), 'utf8'),
    );
    expect(shellManifest['sap.ui5'].resourceRoots['sap.tutorials.admin.abapWorkspaceConfig']).toBe(
      './components/abapWorkspaceConfig',
    );
    expect(shellManifest['sap.ui5'].componentUsages.abapWorkspaceConfigComponent.name).toBe(
      'sap.tutorials.admin.abapWorkspaceConfig',
    );
  });
});
