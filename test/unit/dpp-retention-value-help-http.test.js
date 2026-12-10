import { describe, it, expect, afterAll } from 'vitest';
import cds from '@sap/cds';

const project = cds.test('serve', '--project', '.', '--in-memory');
const ADMIN_AUTH = { auth: { username: 'admin', password: 'admin' } };

afterAll(async () => {
  await cds.emit('shutdown');
  await cds.db?.disconnect();
});

describe('retention organization-attribute value help HTTP contract', () => {
  it('GET without subject parameters returns a bare array of values and descriptions', async () => {
    const response = await project.get('/dpp/retention/organizationAttributeValues', ADMIN_AUTH);
    expect(response.status).toBe(200);
    expect(response.data).toEqual([{
      organizationAttributeValue: 'SAP_DEVELOPERS',
      organizationAttributeValueDescription: 'SAP Developer Tutorials',
    }]);
  });
});
