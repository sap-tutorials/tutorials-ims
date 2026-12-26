import cds from '@sap/cds';

let _cache = null;

export function getAnalyticsContext() {
  if (_cache) return _cache;
  const isHana = cds.db && cds.db.kind === 'hana';
  const entityMap = new Map();
  const sqlNames = {};
  const disallowedColumnsByTable = new Map();
  const allowedColumnsByTable = new Map();
  for (const def of Object.values(cds.model.definitions)) {
    if (def.kind !== 'entity') continue;
    if (!def['@analytics.exposed']) continue;
    if (!def.name.startsWith('com.sap.developers.ims.')) continue;
    if (/^com\.sap\.developers\.ims\.Analytics(QueryHistory|SavedQuery)$/.test(def.name)) continue;
    const projectionName = def.name.split('.').pop();
    const proj = cds.model.definitions[`AnalyticsService.${projectionName}`];
    const sourceDef = proj || def;
    const hanaName = def.name.replace(/\./g, '_').toUpperCase();
    const sqliteName = def.name.replace(/\./g, '_');
    const cols = new Map();
    const projUpper = new Set();
    for (const [name, elem] of Object.entries(sourceDef.elements || {})) {
      if (elem.virtual || elem.target) continue;
      cols.set(name, { type: elem.type, length: elem.length });
      projUpper.add(name.toUpperCase());
    }
    if (proj) {
      const excluded = new Set();
      for (const [name, elem] of Object.entries(def.elements || {})) {
        if (elem.virtual || elem.target) continue;
        if (!projUpper.has(name.toUpperCase())) excluded.add(name.toUpperCase());
      }
      for (const tbl of [projectionName, hanaName, sqliteName]) {
        allowedColumnsByTable.set(tbl.toUpperCase(), projUpper);
        if (excluded.size > 0) disallowedColumnsByTable.set(tbl.toUpperCase(), excluded);
      }
    }
    entityMap.set(projectionName, { columns: cols });
    sqlNames[projectionName] = isHana ? hanaName : sqliteName;
  }
  _cache = { entityMap, sqlNames, disallowedColumnsByTable, allowedColumnsByTable };
  return _cache;
}

export function _resetAnalyticsContextForTest() { _cache = null; }
