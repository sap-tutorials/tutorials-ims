'use strict';

const cds = require('@sap/cds');

const REGISTRY_ENTITIES = new Set([
  'com.sap.developers.ims.VerifiedPrincipals',
  'com.sap.developers.ims.PrincipalRoleGrants',
  'com.sap.developers.ims.PrincipalErasureDecisions',
]);

// #3330 - @cap-js/graphql follows raw db/ associations even when the target is
// not projected on a service. These DB entities carry PII (sapId/email/uuid),
// per-user progress, or internal metadata; none may be reachable by traversal.
// Root-level access to the service projections stays governed by each
// service's own @restrict/@requires + before('READ') handlers.
const PRIVATE_DB_ENTITIES = [
  'UserIdentities',
  'UserMetaData',
  'PrizeRecords',
  'AccomplishmentRecords',
  'DeveloperEnvironmentTabs',
  'DeveloperEnvironmentLinks',
  'TutorialMeta',
  'TutorialRepositories',
  'MyTutorialsByUserId',
  'EventLogo',
].map(name => 'com.sap.developers.ims.' + name);

// Raw associations to TaskRecords: the READ handler that scopes rows per user
// (#1232) only fires when TaskRecords is the root query target, so traversal
// from these parents bypasses it. TaskRecords itself stays a public root.
const PRIVATE_ASSOCIATIONS = {
  'com.sap.developers.ims.Events': ['taskRecords'],
};

// Users stays reachable (Tutorials.author / Advocates.user render bylines) but
// ONLY through this allowlist. Everything else - sapId, email, uuid, legacyId,
// names, khorosId, audit columns and every composition (taskRecords,
// identities, metadata, ...) - is removed from the public GraphQL model.
const USER_PUBLIC_FIELDS = new Set([
  'ID', 'displayName', 'githubLogin', 'khorosLogin', 'khorosAvatarUrl', 'pictureUrl',
  'authoredTutorials', 'tutorialContributions',
]);
const USERS_ENTITY = 'com.sap.developers.ims.Users';

function sourceNames(from) {
  if (!from) return [];
  if (from.ref) return [typeof from.ref[0] === 'string' ? from.ref[0] : from.ref[0]?.id];
  return (from.args || []).flatMap(sourceNames);
}

const ANONYMOUS_PRIVATE_DB_ENTITIES = [
  'com.sap.developers.ims.TutorialContributors',
  'KnowledgeGraphService.Concepts',
];

const ANONYMOUS_PRIVATE_ASSOCIATIONS = {
  'KnowledgeGraphService.TutorialConceptLinks': ['tutorial'],
  'com.sap.developers.ims.TutorialConceptLinks': ['tutorial'],
};

function publicModel(model, { anonymous = false } = {}) {
  // The plugin follows raw database associations and does not honor
  // @cds.api.ignore. Filter its model without changing the real services or DB.
  const copy = JSON.parse(JSON.stringify(model));
  const privateEntities = new Set([
    ...REGISTRY_ENTITIES,
    ...PRIVATE_DB_ENTITIES,
    ...(anonymous ? ANONYMOUS_PRIVATE_DB_ENTITIES : []),
  ]);
  let changed;
  do {
    changed = false;
    for (const [name, definition] of Object.entries(copy.definitions)) {
      if (privateEntities.has(name)) continue;
      const from = definition.projection?.from || definition.query?.SELECT?.from;
      if (sourceNames(from).some(source => privateEntities.has(source))) {
        privateEntities.add(name);
        changed = true;
      }
    }
  } while (changed);

  for (const [definitionName, definition] of Object.entries(copy.definitions)) {
    const elements = definition.elements;
    if (!elements) continue;
    const hidden = new Set();
    const privateAssociations = [
      ...(PRIVATE_ASSOCIATIONS[definitionName] || []),
      ...(anonymous ? (ANONYMOUS_PRIVATE_ASSOCIATIONS[definitionName] || []) : []),
    ];
    for (const [name, element] of Object.entries(elements)) {
      if (name === 'anonymizedAt' || privateAssociations.includes(name) ||
          (definitionName === USERS_ENTITY && !USER_PUBLIC_FIELDS.has(name)) ||
          (anonymous && element.target === 'com.sap.developers.ims.Tutorials') ||
          privateEntities.has(element.target)) {
        hidden.add(name);
        for (const key of element.keys || []) {
          if (key.$generatedFieldName) hidden.add(key.$generatedFieldName);
        }
      }
    }
    for (const [name, element] of Object.entries(elements)) {
      if (hidden.has(name) || hidden.has(element['@odata.foreignKey4'])) delete elements[name];
    }
  }
  return { model: cds.linked(copy), privateEntities };
}

function publicGraphQLServices(services, opts = {}) {
  const anonymous = Boolean(opts?.anonymous);
  const models = new Map();
  return Object.fromEntries(Object.entries(services).map(([name, service]) => {
    if (!models.has(service.model)) models.set(service.model, publicModel(service.model, { anonymous }));
    const safe = models.get(service.model);
    const entities = Object.fromEntries(Object.entries(service.entities)
      .filter(([, entity]) => !safe.privateEntities.has(entity.name))
      .map(([key, entity]) => [key, safe.model.definitions[entity.name]]));
    // Keep every original handler, authorization check and request context.
    // Only GraphQL metadata uses the separately linked model.
    return [name, {
      name: service.name,
      model: safe.model,
      entities,
      dispatch: (...args) => service.dispatch(...args),
    }];
  }));
}

module.exports = { publicGraphQLServices };
