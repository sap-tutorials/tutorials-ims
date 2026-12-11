import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

const mta = parse(readFileSync(new URL('../../.deploy/mta.yaml', import.meta.url), 'utf8'));
const retention = mta.resources.find(resource => resource.name === 'tutorials-retention')
  .parameters.config.dataPrivacyConfiguration.retentionConfiguration;

describe('NextGen retention provisioning configuration', () => {
  it('registers organization attributes beside applicationConfiguration without archive-only bypass', () => {
    expect(retention.applicationConfiguration.archiveOnly).not.toBe(true);
    expect(retention.applicationConfiguration.organizationAttributes).toBeUndefined();
    expect(retention.organizationAttributes).toEqual([{
      organizationAttributeName: 'application',
      organizationAttributeDescription: 'Application',
      organizationAttributeBaseURL: '~{srv-api/srv-url}',
      organizationAttributeValueHelpEndPoint: '/dpp/retention/organizationAttributeValues',
    }]);
  });

  it('registers the Developer role and existing blocking callbacks', () => {
    expect(retention.applicationConfiguration.dataSubjectRoles).toBeUndefined();
    expect(retention.dataSubjectRoles).toEqual([{
      dataSubjectRoleName: 'Developer',
      dataSubjectDescription: 'Developer',
      dataSubjectBaseURL: '~{srv-api/srv-url}',
      dataSubjectBlockingEndPoint: '/dpp/retention/dataSubjectBlocking',
      dataSubjectInformationEndPoint: '/dpp/retention/dataSubjectInformation',
      dataSubjectsDestroyingEndPoint: '/dpp/retention/dataSubjectsDestroying',
    }]);
  });
});
