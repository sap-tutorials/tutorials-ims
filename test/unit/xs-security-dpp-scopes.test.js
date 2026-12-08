// #977 — Verifies XSUAA scopes, approuter routes, and MTA resource wiring for
// BTP Data Privacy Integration (/dpp/information and /dpp/retention).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import YAML from 'yaml';

const XSUAA_FILES = [
  'xs-security.json',
  '.deploy/xs-security.json',
  'xs-security-prod.json',
  '.deploy/xs-security-prod.json',
];

describe.each(XSUAA_FILES)('%s — DPI scopes (#977)', (relPath) => {
  const cfg = JSON.parse(readFileSync(join(process.cwd(), relPath), 'utf8'));

  it('declares $XSAPPNAME.PersonalDataManagerUser and $XSAPPNAME.DataRetentionManagerUser scopes', () => {
    const names = (cfg.scopes ?? []).map((s) => s.name);
    expect(names).toContain('$XSAPPNAME.PersonalDataManagerUser');
    expect(names).toContain('$XSAPPNAME.DataRetentionManagerUser');
  });

  it('grants both DPI scopes to Admin and SuperAdmin role-templates', () => {
    for (const tplName of ['Admin', 'SuperAdmin']) {
      const tpl = (cfg['role-templates'] ?? []).find((rt) => rt.name === tplName);
      expect(tpl, `${relPath} missing role-template ${tplName}`).toBeTruthy();
      expect(tpl['scope-references']).toContain('$XSAPPNAME.PersonalDataManagerUser');
      expect(tpl['scope-references']).toContain('$XSAPPNAME.DataRetentionManagerUser');
    }
  });

  it('does NOT auto-grant DPI scopes via top-level authorities', () => {
    expect(cfg.authorities).not.toContain('$XSAPPNAME.PersonalDataManagerUser');
    expect(cfg.authorities).not.toContain('$XSAPPNAME.DataRetentionManagerUser');
  });
});

describe('approuter/xs-app.json — /dpp/* routes (#977)', () => {
  const xsApp = JSON.parse(readFileSync(join(process.cwd(), 'approuter/xs-app.json'), 'utf8'));

  it('routes /dpp/information and /dpp/retention to srv-api under Admin scope and sap.default IdP', () => {
    const infoRoute = xsApp.routes.find((r) => r.source === '^/dpp/information(.*)$');
    const retRoute = xsApp.routes.find((r) => r.source === '^/dpp/retention(.*)$');
    for (const route of [infoRoute, retRoute]) {
      expect(route).toBeTruthy();
      expect(route.destination).toBe('srv-api');
      expect(route.authenticationType).toBe('xsuaa');
      expect(route.identityProvider).toBe('sap.default');
      expect(route.dynamicIdentityProvider).toBe(false);
      expect(route.scope).toBe('$XSAPPNAME.Admin');
    }
  });
});

describe('.deploy/mta.yaml — BTP DPI service resources (#977)', () => {
  const mta = YAML.parse(readFileSync(join(process.cwd(), '.deploy/mta.yaml'), 'utf8'));

  it('declares optional tutorials-information and tutorials-retention resources and binds them to tutorials-srv', () => {
    const srv = mta.modules.find((m) => m.name === 'tutorials-srv');
    const reqNames = (srv?.requires ?? []).map((r) => r.name);
    expect(reqNames).toContain('tutorials-information');
    expect(reqNames).toContain('tutorials-retention');

    const infoRes = mta.resources.find((r) => r.name === 'tutorials-information');
    const retRes = mta.resources.find((r) => r.name === 'tutorials-retention');
    expect(infoRes).toBeTruthy();
    expect(infoRes.optional).toBe(true);
    expect(infoRes.parameters.service).toBe('data-privacy-integration-service');
    expect(infoRes.parameters['service-plan']).toBe('data-privacy-internal');
    expect(
      infoRes.parameters.config.dataPrivacyConfiguration.informationConfiguration.components[0]
        .serviceEndPoints[0].serviceEndPoint
    ).toBe('/dpp/information');

    expect(retRes).toBeTruthy();
    expect(retRes.optional).toBe(true);
    expect(retRes.parameters.service).toBe('data-privacy-integration-service');
    expect(retRes.parameters['service-plan']).toBe('data-privacy-internal');
    expect(
      retRes.parameters.config.dataPrivacyConfiguration.retentionConfiguration
        .applicationConfiguration.iLMObjectDiscoveryEndPoint
    ).toBe('/dpp/retention/iLMObjects');
  });
});
