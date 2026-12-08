import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, describe, it } from 'vitest';
import cds from '@sap/cds';

describe('DataPrivacyService metadata & Admin UI wiring', () => {
  it('service DataPrivacyService is defined', async () => {
    const csn = await cds.load('srv/data-privacy-service.cds');
    const svc = csn.definitions['DataPrivacyService'];
    expect(svc).toBeDefined();
  });

  it('carries @requires annotation set to Admin', async () => {
    const csn = await cds.load('srv/data-privacy-service.cds');
    const svc = csn.definitions['DataPrivacyService'];
    expect(svc['@requires']).toBe('Admin');
  });

  it('carries @path annotation set to /admin/data-privacy', async () => {
    const csn = await cds.load('srv/data-privacy-service.cds');
    const svc = csn.definitions['DataPrivacyService'];
    expect(svc['@path']).toBe('/admin/data-privacy');
  });

  it('defines exportDataSubject, getDpiConfig, and setDpiLaunchpadUrl operations', async () => {
    const csn = await cds.load('srv/data-privacy-service.cds');
    expect(csn.definitions['DataPrivacyService.exportDataSubject']).toBeDefined();
    expect(csn.definitions['DataPrivacyService.getDpiConfig']).toBeDefined();
    expect(csn.definitions['DataPrivacyService.setDpiLaunchpadUrl']).toBeDefined();
  });

  it('wires GDPR JSON download and BTP DPI UI links in Privacy.view.xml & Privacy.controller.js', () => {
    const viewXml = readFileSync(
      join(process.cwd(), 'app/admin-shell/webapp/view/Privacy.view.xml'),
      'utf8'
    );
    const controllerJs = readFileSync(
      join(process.cwd(), 'app/admin-shell/webapp/controller/Privacy.controller.js'),
      'utf8'
    );
    const componentJs = readFileSync(
      join(process.cwd(), 'app/admin-shell/webapp/Component.js'),
      'utf8'
    );

    expect(viewXml).toContain('id="downloadGdprJsonBtn"');
    expect(viewXml).toContain('press=".onDownloadGdprJson"');
    expect(viewXml).toContain('id="openDpiUiBtn"');
    expect(viewXml).toContain('press=".onOpenDpiUi"');
    expect(viewXml).toContain('id="verifyDpiInfoBtn"');
    expect(viewXml).toContain('id="verifyDpiRetentionBtn"');

    expect(controllerJs).toContain('onDownloadGdprJson');
    expect(controllerJs).toContain('/admin/data-privacy/exportDataSubject');
    expect(controllerJs).toContain('onOpenDpiUi');
    expect(controllerJs).toContain('onSaveDpiUrl');
    expect(controllerJs).toContain('/dpp/information');
    expect(controllerJs).toContain('/dpp/retention/iLMObjects');

    expect(componentJs).toContain('"/dpp/"');
  });
});
