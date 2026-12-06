'use strict';

const cds = require('@sap/cds');

const REGISTRY_ENTITIES = new Set([
  'com.sap.developers.ims.VerifiedPrincipals',
  'com.sap.developers.ims.PrincipalRoleGrants',
  'com.sap.developers.ims.PrincipalErasureDecisions',
]);

function sourceNames(from) {
  if (!from) return [];
  if (from.ref) return [typeof from.ref[0] === 'string' ? from.ref[0] : from.ref[0]?.id];
  return (from.args || []).flatMap(sourceNames);
}

function publicModel(model) {
  // The plugin follows raw database associations and does not honor
  // @cds.api.ignore. Filter its model without changing the real services or DB.
  const copy = JSON.parse(JSON.stringify(model));
  const privateEntities = new Set(REGISTRY_ENTITIES);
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

  for (const definition of Object.values(copy.definitions)) {
    const elements = definition.elements;
    if (!elements) continue;
    const hidden = new Set();
    for (const [name, element] of Object.entries(elements)) {
      if (name === 'anonymizedAt' || privateEntities.has(element.target)) {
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

function publicGraphQLServices(services) {
  const models = new Map();
  return Object.fromEntries(Object.entries(services).map(([name, service]) => {
    if (!models.has(service.model)) models.set(service.model, publicModel(service.model));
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
