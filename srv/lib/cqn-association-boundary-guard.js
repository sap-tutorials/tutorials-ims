// srv/lib/cqn-association-boundary-guard.js
//
// Enforces two CQN association-traversal invariants across CAP protocols
// (HCQL, MCP `query`, GraphQL, and OData):
//   1. [#HIGH-02] Service-boundary membership: on services with strict entity
//      surfaces (e.g. AuthorService, AnalyticsService, ExportsService,
//      ConsolidationService), a READ query may not traverse associations into
//      entities outside the service's exposed entity set.
//   2. [#NEW-05] Target-entity authorization parity: traversing an association
//      into another service entity via scalar path (`a.b`), `inline`, `expand`,
//      `where`, `having`, `groupBy`, or `orderBy` enforces the target entity's
//      `@requires` and READ `@restrict` roles just like a direct root query.
//   3. [#MED-02 / #3168] Nested `Tutorials` expands inherit the `ROLE_GATED`
//      visibility filter when the caller lacks `Tutorial.PreRelease`.

import cds from '@sap/cds';

function extractProjectionSource(def) {
  const from = def?.projection?.from || def?.query?.SELECT?.from;
  if (!from?.ref?.length) return null;
  const first = from.ref[0];
  return typeof first === 'string' ? first : first?.id || null;
}

function isAuthenticatedUser(user) {
  return Boolean(user && !user._is_anonymous && user.id && user.id !== 'anonymous');
}

function checkSingleRole(user, role) {
  if (!role || role === 'any') return true;
  if (role === 'authenticated-user') return isAuthenticatedUser(user);
  if (!isAuthenticatedUser(user)) return false;
  if (user._is_privileged || user.is?.('system-user')) return true;
  return Boolean(user.is?.(role));
}

function userSatisfiesEntityAuth(user, entityDef) {
  if (!entityDef) return true;
  const reqRoles = entityDef['@requires'];
  if (reqRoles) {
    const list = Array.isArray(reqRoles) ? reqRoles : [reqRoles];
    if (!list.some((r) => checkSingleRole(user, r))) return false;
  }
  const restricts = entityDef['@restrict'];
  if (Array.isArray(restricts) && restricts.length > 0) {
    const readGrants = restricts.filter((g) => {
      if (!g?.grant) return true;
      const grants = Array.isArray(g.grant) ? g.grant : [g.grant];
      return grants.includes('*') || grants.includes('READ');
    });
    if (readGrants.length > 0) {
      const allowed = readGrants.some((g) => {
        if (!g.to) return true;
        const tos = Array.isArray(g.to) ? g.to : [g.to];
        return tos.some((r) => checkSingleRole(user, r));
      });
      if (!allowed) return false;
    }
  }
  return true;
}

function isTutorialsTarget(targetName) {
  return (
    targetName === 'com.sap.developers.ims.Tutorials' ||
    (typeof targetName === 'string' && targetName.endsWith('.Tutorials'))
  );
}

function canReadRoleGatedTutorials(user) {
  return Boolean(
    user?.is?.('Tutorial.PreRelease') ||
    user?.is?.('Admin') ||
    user?.is?.('InternalWrite') ||
    user?._is_privileged
  );
}

function injectRoleGatedFilterOnExpandItem(colItem) {
  if (!colItem || typeof colItem !== 'object' || !Array.isArray(colItem.expand)) return;
  const ref = colItem.ref;
  if (!Array.isArray(ref) || ref.length === 0) return;
  const lastIdx = ref.length - 1;
  const lastSeg = ref[lastIdx];
  const roleGatedPred = [
    '(',
    { ref: ['visibility'] }, 'is', 'null',
    'or',
    { ref: ['visibility'] }, '!=', { val: 'ROLE_GATED' },
    ')',
  ];
  if (typeof lastSeg === 'string') {
    ref[lastIdx] = { id: lastSeg, where: roleGatedPred };
  } else if (lastSeg && typeof lastSeg === 'object' && typeof lastSeg.id === 'string') {
    if (Array.isArray(lastSeg.where) && lastSeg.where.length > 0) {
      lastSeg.where = ['(', ...lastSeg.where, ')', 'and', ...roleGatedPred];
    } else {
      lastSeg.where = roleGatedPred;
    }
  }
}

export function buildServiceBoundaryMaps(srv) {
  const model = srv.model || cds.model;
  const exposedByName = new Map();
  const exposedBySource = new Map();
  for (const entity of Object.values(srv.entities || {})) {
    if (!entity?.name) continue;
    exposedByName.set(entity.name, entity);
    const src = extractProjectionSource(entity);
    if (src && !exposedBySource.has(src)) {
      exposedBySource.set(src, entity);
    }
  }
  return { model, exposedByName, exposedBySource };
}

export function validateSelectAssociations(selectCqn, rootDef, user, maps, { enforceServiceMembership = false } = {}) {
  if (!selectCqn || !rootDef?.elements) return null;
  const { model, exposedByName, exposedBySource } = maps;

  function resolveStep(curDef, segName) {
    const el = curDef?.elements?.[segName];
    if (!el || !el.isAssociation || !el.target) return null;
    const directSvcDef = exposedByName.get(el.target);
    const sourceSvcDef = exposedBySource.get(el.target);
    const serviceTarget = directSvcDef || sourceSvcDef || null;
    if (enforceServiceMembership && !serviceTarget) {
      return {
        errorStatus: 400,
        errorMessage: `Association '${segName}' target is not exposed in this service`,
      };
    }
    const effectiveDef = serviceTarget || model?.definitions?.[el.target] || null;
    if (serviceTarget && !userSatisfiesEntityAuth(user, serviceTarget)) {
      return {
        errorStatus: 403,
        errorMessage: `Forbidden traversal into '${serviceTarget.name}'`,
      };
    }
    return { targetDef: effectiveDef, targetName: serviceTarget?.name || el.target };
  }

  function walkRefChain(curDef, refArr, nestedExpand, nestedInline, ownerColItem) {
    if (!Array.isArray(refArr)) return null;
    let def = curDef;
    let lastTargetName = null;
    for (let i = 0; i < refArr.length; i++) {
      const seg = refArr[i];
      const segName = typeof seg === 'string' ? seg : seg?.id;
      if (!segName || segName === '$self') continue;
      if (seg && typeof seg === 'object' && Array.isArray(seg.where)) {
        const wErr = walkExprList(def, seg.where);
        if (wErr) return wErr;
      }
      const step = resolveStep(def, segName);
      if (!step) break;
      if (step.errorStatus) return step;
      def = step.targetDef;
      lastTargetName = step.targetName;
    }
    if (lastTargetName && isTutorialsTarget(lastTargetName) && !canReadRoleGatedTutorials(user)) {
      if (ownerColItem && Array.isArray(nestedExpand)) {
        injectRoleGatedFilterOnExpandItem(ownerColItem);
      }
    }
    if (Array.isArray(nestedExpand) && def) {
      const eErr = walkColumns(def, nestedExpand);
      if (eErr) return eErr;
    }
    if (Array.isArray(nestedInline) && def) {
      const iErr = walkColumns(def, nestedInline);
      if (iErr) return iErr;
    }
    return null;
  }

  function walkColumns(curDef, cols) {
    if (!Array.isArray(cols)) return null;
    for (const c of cols) {
      if (!c || typeof c !== 'object') continue;
      if (Array.isArray(c.ref)) {
        const err = walkRefChain(curDef, c.ref, c.expand, c.inline, c);
        if (err) return err;
      } else {
        const err = walkExpr(curDef, c);
        if (err) return err;
      }
    }
    return null;
  }

  function walkExpr(curDef, node) {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) return walkExprList(curDef, node);
    if (node.SELECT) {
      const subTargetName = node.SELECT.from?.ref?.[0];
      const subName = typeof subTargetName === 'string' ? subTargetName : subTargetName?.id;
      const subDef = (subName && (exposedByName.get(subName) || model?.definitions?.[subName])) || curDef;
      return validateSelectAssociations(node.SELECT, subDef, user, maps, { enforceServiceMembership });
    }
    if (Array.isArray(node.ref)) {
      return walkRefChain(curDef, node.ref, node.expand, node.inline, node);
    }
    if (Array.isArray(node.args)) {
      const err = walkExprList(curDef, node.args);
      if (err) return err;
    }
    if (Array.isArray(node.xpr)) {
      const err = walkExprList(curDef, node.xpr);
      if (err) return err;
    }
    if (node.expr) {
      const err = walkExpr(curDef, node.expr);
      if (err) return err;
    }
    return null;
  }

  function walkExprList(curDef, list) {
    for (const item of list) {
      const err = walkExpr(curDef, item);
      if (err) return err;
    }
    return null;
  }

  if (Array.isArray(selectCqn.from?.ref) && selectCqn.from.ref.length > 1) {
    const fErr = walkRefChain(rootDef, selectCqn.from.ref.slice(1), null, null, null);
    if (fErr) return fErr;
  }
  const cErr = walkColumns(rootDef, selectCqn.columns);
  if (cErr) return cErr;
  for (const clause of ['where', 'having', 'groupBy', 'orderBy']) {
    if (selectCqn[clause]) {
      const err = walkExpr(rootDef, selectCqn[clause]);
      if (err) return err;
    }
  }
  return null;
}

const STRICT_MEMBERSHIP_SERVICES = new Set([
  'AuthorService',
  'AnalyticsService',
  'ExportsService',
  'ConsolidationService',
]);

export function registerAssociationBoundaryGuards(services = cds.services) {
  for (const [name, srv] of Object.entries(services || {})) {
    if (!(srv instanceof cds.ApplicationService)) continue;
    if (srv.__assocBoundaryGuardRegistered) continue;
    srv.__assocBoundaryGuardRegistered = true;
    const enforceServiceMembership = STRICT_MEMBERSHIP_SERVICES.has(name);
    let cachedMaps = null;
    srv.before('READ', '*', (req) => {
      const sel = req.query?.SELECT;
      if (!sel || !req.target) return;
      if (!cachedMaps) cachedMaps = buildServiceBoundaryMaps(srv);
      const violation = validateSelectAssociations(
        sel,
        req.target,
        req.user,
        cachedMaps,
        { enforceServiceMembership },
      );
      if (violation) {
        return req.reject(violation.errorStatus, violation.errorMessage);
      }
    });
  }
}
