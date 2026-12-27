const ANON_VALUE = 'ANONYMIZED';
import { randomUUID } from 'node:crypto';

/**
 * Build the set of operations needed to anonymize a user.
 * Returns an operations descriptor — the caller (service handler) executes them.
 */
export function buildAnonymizationOps(user) {
  return {
    userUpdate: {
      ID: user.ID,
      sapId: null,
      uuid: randomUUID(),
      firstName: ANON_VALUE,
      lastName: ANON_VALUE,
      email: null,
      displayName: ANON_VALUE,
      createdBy: ANON_VALUE,
      modifiedBy: ANON_VALUE,
    },
    deleteMetadata: true,
    auditFieldsValue: ANON_VALUE
  };
}
