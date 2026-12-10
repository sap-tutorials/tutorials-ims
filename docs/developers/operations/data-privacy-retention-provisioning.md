# NextGen retention provisioning

`tutorials-retention` uses the `data-privacy-internal` plan of
`data-privacy-integration-service`. An application/subscription entitlement alone
does not expose this service plan in the Cloud Foundry marketplace.

The broker rejects the former configuration with
`Organization Attributes must be present if archiveOnly flag is false`.
Keep blocking/retention enabled; do not set `archiveOnly: true` to bypass this.

The main MTA registers these arrays directly under `retentionConfiguration`,
beside `applicationConfiguration`:

- `dataSubjectRoles`: the existing `Developer` role and its blocking,
  information, and destruction callbacks.
- `organizationAttributes`: the `application` attribute with a subject-independent
  value-help URL, `/dpp/retention/organizationAttributeValues`.

The authenticated REST function returns a bare JSON array containing
`organizationAttributeValue: "SAP_DEVELOPERS"` and its description. The existing
subject-specific `dataSubjectOrganizationAttributeValues` action is unchanged.
The service retains its `DataRetentionManagerUser`/`Admin` access restriction.

Validate the correction on DEV after review/merge, including service provisioning
and the authenticated value-help GET, before promotion. A failed, unbound PROD
instance may require explicit cleanup/recreation after approval; do not report it
as provisioned or bind it while its last operation is failed.

Authoritative contracts:

- [SAP NextGen dynamic-discovery configuration](https://help.sap.com/docs/data-privacy-integration/development/transaction-master-with-ilm-object-discovery-data-privacy-integration-nextgen)
- [SAP NextGen configuration parameters](https://help.sap.com/docs/data-privacy-integration/development/retention-management-configuration-parameters-data-privacy-integration-nextgen)
- [SAP CAP value-help HTTP contract](https://github.com/cap-js/data-privacy/blob/5f35df03a7e0dd81a6a7de5820a86c60ec6fa239/tests/retention/discovery.test.js#L172-L187)

Use the actual JSON examples for array nesting: the parameter-table nesting is
inconsistent with both published examples. Provisioning registers the attribute
definition and value-help endpoint, not a static list of values.
