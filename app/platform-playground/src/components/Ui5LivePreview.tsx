import {
  type CSSProperties,
  type FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '@ui5/webcomponents-react/Button';
import { Tag } from '@ui5/webcomponents-react/Tag';

export interface Ui5LivePreviewProps {
  files: Array<{ name: string; content: string }>;
  entities: string[];
  csn?: Record<string, unknown> | null;
  onODataRequest: (req: {
    method: string;
    path: string;
    body?: string;
  }) => Promise<{ status: number; body: string; json?: unknown }>;
}

interface ValueListMeta {
  collectionPath: string;
  valueProperty: string;
  displayProperty?: string;
  label?: string;
  fixedValues?: boolean;
}

interface EntityFieldMeta {
  name: string;
  label: string;
  type: string;
  isKey: boolean;
  valueList?: ValueListMeta;
}

interface HeaderInfoMeta {
  typeName: string;
  typeNamePlural: string;
  titleField?: string;
  descriptionField?: string;
}

interface LineItemColMeta {
  field: string;
  label: string;
}

interface FacetMeta {
  label: string;
  fields: LineItemColMeta[];
}

interface DataPointMeta {
  id: string;
  title: string;
  valueField: string;
  targetValue?: number;
  criticalityField?: string;
  criticalityLiteral?: number;
  visualization?: 'Number' | 'Rating' | 'Progress';
}

interface ChartAnnotationMeta {
  title: string;
  description?: string;
  chartType: 'bar' | 'donut';
  dimensionField: string;
  measureField: string;
}

interface EntityPreviewMeta {
  fullName: string;
  shortName: string;
  servicePath: string;
  entityPath: string;
  readOnly: boolean;
  keys: string[];
  fields: EntityFieldMeta[];
  headerInfo: HeaderInfoMeta;
  lineItems: LineItemColMeta[];
  selectionFields: string[];
  facets: FacetMeta[];
  headerDataPoints: DataPointMeta[];
  chart?: ChartAnnotationMeta;
}

interface ODataLogEntry {
  id: number;
  time: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  source: 'fiori' | 'iframe';
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function humanizeField(name: string): string {
  return name
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/^\w/, (ch) => ch.toUpperCase());
}

function generateBridgeToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `ui5-bridge-${crypto.randomUUID()}`;
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return `ui5-bridge-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
  }
  return `ui5-bridge-${Date.now().toString(36)}`;
}

function unwrapAnnotationArray(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  const rec = asRecord(raw);
  if (!rec) return [];
  if (Array.isArray(rec.$value)) return rec.$value;
  if (Array.isArray(rec.Data)) return rec.Data;
  return [];
}

function extractEnumName(val: unknown): string {
  if (typeof val === 'string') {
    return val.replace(/^#/, '').split('/').pop()?.trim() ?? '';
  }
  const rec = asRecord(val);
  if (!rec) return '';
  if (typeof rec['#'] === 'string') return rec['#'].replace(/^#/, '').trim();
  if (typeof rec['$EnumMember'] === 'string') {
    return rec['$EnumMember'].split('/').pop()?.trim() ?? '';
  }
  return '';
}

function extractExprField(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return value.replace(/^['"]|['"]$/g, '').trim() || undefined;
  }
  const rec = asRecord(value);
  if (!rec) return undefined;
  if (typeof rec['='] === 'string') return rec['='].trim();
  if (typeof rec['$PropertyPath'] === 'string') return rec['$PropertyPath'].trim();
  if (typeof rec['$Path'] === 'string') return rec['$Path'].trim();
  if (typeof rec['$AnnotationPath'] === 'string') return rec['$AnnotationPath'].trim();
  if (typeof rec['Value'] === 'string') return rec['Value'].trim();
  if (rec['Value']) return extractExprField(rec['Value']);
  return undefined;
}

function extractValueListMeta(el: Record<string, unknown>, elName: string): ValueListMeta | undefined {
  const rawVl = asRecord(el['@Common.ValueList']) ?? asRecord(el['@Common.ValueList#default']);
  if (!rawVl) return undefined;
  const collectionPath =
    typeof rawVl.CollectionPath === 'string' && rawVl.CollectionPath.trim()
      ? rawVl.CollectionPath.trim()
      : undefined;
  if (!collectionPath) return undefined;

  const params = unwrapAnnotationArray(rawVl.Parameters);
  let valueProperty = elName;
  let displayProperty: string | undefined;

  for (const p of params) {
    const pRec = asRecord(p);
    if (!pRec) continue;
    const vlProp =
      typeof pRec.ValueListProperty === 'string' ? pRec.ValueListProperty.trim() : undefined;
    if (!vlProp) continue;
    const pType = typeof pRec.$Type === 'string' ? pRec.$Type : '';
    if (pType.includes('DisplayOnly')) {
      if (!displayProperty) displayProperty = vlProp;
    } else if (pRec.LocalDataProperty !== undefined || pType.includes('InOut') || pType.includes('Out')) {
      valueProperty = vlProp;
    } else if (!displayProperty && vlProp !== valueProperty) {
      displayProperty = vlProp;
    }
  }

  return {
    collectionPath,
    valueProperty,
    displayProperty,
    label: typeof rawVl.Label === 'string' ? rawVl.Label : undefined,
    fixedValues: el['@Common.ValueListWithFixedValues'] === true,
  };
}

function extractDataPointMeta(
  id: string,
  rawDp: unknown,
  fields: EntityFieldMeta[]
): DataPointMeta | null {
  const dp = asRecord(rawDp);
  if (!dp) return null;
  const valueField = extractExprField(dp.Value);
  if (!valueField) return null;
  const fieldMeta = fields.find((f) => f.name === valueField);
  const title =
    (typeof dp.Title === 'string' && dp.Title) ||
    fieldMeta?.label ||
    humanizeField(valueField);
  const targetValue =
    typeof dp.TargetValue === 'number' && Number.isFinite(dp.TargetValue)
      ? dp.TargetValue
      : undefined;
  const criticalityLiteral =
    typeof dp.Criticality === 'number' && Number.isFinite(dp.Criticality)
      ? dp.Criticality
      : undefined;
  const criticalityField =
    criticalityLiteral === undefined ? extractExprField(dp.Criticality) : undefined;
  const vizName = extractEnumName(dp.Visualization).toLowerCase();
  const visualization: DataPointMeta['visualization'] =
    vizName.includes('rating')
      ? 'Rating'
      : vizName.includes('progress')
      ? 'Progress'
      : 'Number';
  return {
    id,
    title,
    valueField,
    targetValue,
    criticalityField,
    criticalityLiteral,
    visualization,
  };
}

function extractChartMeta(
  def: Record<string, unknown> | null,
  fields: EntityFieldMeta[]
): ChartAnnotationMeta | undefined {
  if (!def) return undefined;
  let rawChart = asRecord(def['@UI.Chart']);
  if (!rawChart) {
    for (const [k, v] of Object.entries(def)) {
      if (k.startsWith('@UI.Chart#')) {
        const rec = asRecord(v);
        if (rec) {
          rawChart = rec;
          break;
        }
      }
    }
  }
  if (!rawChart) return undefined;

  const dims = unwrapAnnotationArray(rawChart.Dimensions)
    .map((d) => extractExprField(d))
    .filter((d): d is string => Boolean(d));
  const measures = unwrapAnnotationArray(rawChart.Measures)
    .map((m) => extractExprField(m))
    .filter((m): m is string => Boolean(m));

  const dimensionField =
    dims[0] ?? fields.find((f) => !f.isKey && f.type.toLowerCase().includes('string'))?.name ?? fields[0]?.name;
  const measureField =
    measures[0] ??
    fields.find((f) => /int|dec|double|float/i.test(f.type) && !f.isKey)?.name ??
    fields[1]?.name ??
    fields[0]?.name;

  if (!dimensionField || !measureField) return undefined;

  const chartEnum = extractEnumName(rawChart.ChartType).toLowerCase();
  const chartType: 'bar' | 'donut' =
    chartEnum.includes('donut') || chartEnum.includes('pie') ? 'donut' : 'bar';

  return {
    title:
      (typeof rawChart.Title === 'string' && rawChart.Title) ||
      `${humanizeField(measureField)} by ${humanizeField(dimensionField)}`,
    description: typeof rawChart.Description === 'string' ? rawChart.Description : undefined,
    chartType,
    dimensionField,
    measureField,
  };
}

function inferServiceBasePath(
  csn: Record<string, unknown> | null | undefined,
  files: Array<{ name: string; content: string }>
): string {
  const defs = asRecord(csn?.definitions) ?? csn;
  if (defs) {
    for (const [defName, rawDef] of Object.entries(defs)) {
      const def = asRecord(rawDef);
      if (!def || def.kind !== 'service') continue;
      const pathAnn = def['@path'];
      if (typeof pathAnn === 'string' && pathAnn.trim()) {
        return pathAnn.startsWith('/') ? pathAnn.replace(/\/+$/, '') : `/${pathAnn.replace(/\/+$/, '')}`;
      }
      const slug = defName
        .split('.')
        .pop()!
        .replace(/Service$/i, '')
        .toLowerCase();
      if (slug) return `/odata/v4/${slug}`;
    }
  }

  for (const file of files) {
    if (!file.name.endsWith('.cds')) continue;
    const pathMatch = /@\(\s*path\s*:\s*['"]([^'"]+)['"]\s*\)|@path\s*:\s*['"]([^'"]+)['"]/i.exec(
      file.content
    );
    const matchedPath = pathMatch?.[1] ?? pathMatch?.[2];
    if (matchedPath) {
      return matchedPath.startsWith('/')
        ? matchedPath.replace(/\/+$/, '')
        : `/${matchedPath.replace(/\/+$/, '')}`;
    }
    const svcMatch = /\bservice\s+([A-Za-z0-9_.]+)/.exec(file.content);
    if (svcMatch) {
      const slug = svcMatch[1]
        .split('.')
        .pop()!
        .replace(/Service$/i, '')
        .toLowerCase();
      if (slug) return `/odata/v4/${slug}`;
    }
  }

  return '/odata/v4/catalog';
}

function resolveEntityDefinition(
  csn: Record<string, unknown> | null | undefined,
  entityName: string
): { fullName: string; def: Record<string, unknown> | null } {
  const defs = asRecord(csn?.definitions) ?? csn;
  if (!defs) return { fullName: entityName, def: null };

  const exact = asRecord(defs[entityName]);
  if (exact && exact.kind === 'entity') {
    return { fullName: entityName, def: exact };
  }

  const short = entityName.split('.').pop() ?? entityName;
  let fallbackMatch: { fullName: string; def: Record<string, unknown> } | null = null;
  for (const [key, raw] of Object.entries(defs)) {
    const rec = asRecord(raw);
    if (!rec || rec.kind !== 'entity') continue;
    const keyShort = key.split('.').pop();
    if (keyShort === short) {
      if (key.includes('Service.')) {
        return { fullName: key, def: rec };
      }
      fallbackMatch = { fullName: key, def: rec };
    }
  }
  return fallbackMatch ?? { fullName: entityName, def: null };
}

function extractEntityMeta(
  entityName: string,
  csn: Record<string, unknown> | null | undefined,
  servicePath: string
): EntityPreviewMeta {
  const shortName = entityName.split('.').pop() ?? entityName;
  const { fullName, def } = resolveEntityDefinition(csn, entityName);

  const elements = asRecord(def?.elements);
  const fields: EntityFieldMeta[] = [];
  if (elements) {
    for (const [elName, rawEl] of Object.entries(elements)) {
      const el = asRecord(rawEl);
      if (!el) continue;
      const rawType = typeof el.type === 'string' ? el.type : 'cds.String';
      if (rawType === 'cds.Association' || rawType === 'cds.Composition') continue;
      const label =
        (typeof el['@Common.Label'] === 'string' && el['@Common.Label']) ||
        (typeof el['@title'] === 'string' && el['@title']) ||
        humanizeField(elName);
      fields.push({
        name: elName,
        label,
        type: rawType.replace(/^cds\./, ''),
        isKey: el.key === true,
        valueList: extractValueListMeta(el, elName),
      });
    }
  }

  const keys = fields.filter((f) => f.isKey).map((f) => f.name);
  if (keys.length === 0 && fields.some((f) => f.name === 'ID' || f.name === 'id')) {
    keys.push(fields.find((f) => f.name === 'ID' || f.name === 'id')!.name);
  }

  // @UI.HeaderInfo
  const rawHeader = asRecord(def?.['@UI.HeaderInfo']);
  const headerInfo: HeaderInfoMeta = {
    typeName:
      (typeof rawHeader?.TypeName === 'string' && rawHeader.TypeName) ||
      shortName.replace(/s$/i, ''),
    typeNamePlural:
      (typeof rawHeader?.TypeNamePlural === 'string' && rawHeader.TypeNamePlural) || shortName,
    titleField: extractExprField(rawHeader?.Title),
    descriptionField: extractExprField(rawHeader?.Description),
  };

  // @UI.LineItem (supports both [...] and { $value: [...] } from fiori-elements-fpm-exercises-codejam)
  let rawLineItems = unwrapAnnotationArray(def?.['@UI.LineItem']);
  if (rawLineItems.length === 0 && def) {
    for (const [k, v] of Object.entries(def)) {
      if (k.startsWith('@UI.LineItem#')) {
        const candidate = unwrapAnnotationArray(v);
        if (candidate.length > 0) {
          rawLineItems = candidate;
          break;
        }
      }
    }
  }
  const lineItems: LineItemColMeta[] = [];
  for (const item of rawLineItems) {
    const rec = asRecord(item);
    if (!rec) continue;
    const field = extractExprField(rec.Value ?? rec);
    if (!field) continue;
    const fieldMeta = fields.find((f) => f.name === field);
    const label =
      (typeof rec.Label === 'string' && rec.Label) || fieldMeta?.label || humanizeField(field);
    lineItems.push({ field, label });
  }
  if (lineItems.length === 0 && fields.length > 0) {
    for (const f of fields) {
      lineItems.push({ field: f.name, label: f.label });
    }
  }

  // @UI.SelectionFields (supports both [...] and { $value: [...] })
  const rawSel = unwrapAnnotationArray(def?.['@UI.SelectionFields']);
  const selectionFields = rawSel
    .map((s) => extractExprField(s))
    .filter((s): s is string => Boolean(s));

  // @UI.Facets (supports both [...] and { $value: [...] })
  const rawFacets = unwrapAnnotationArray(def?.['@UI.Facets']);
  const facets: FacetMeta[] = [];
  for (const rawFacet of rawFacets) {
    const fRec = asRecord(rawFacet);
    if (!fRec) continue;
    const label =
      (typeof fRec.Label === 'string' && fRec.Label) ||
      (typeof fRec.ID === 'string' && humanizeField(fRec.ID)) ||
      'Details';
    const target = extractExprField(fRec.Target) ?? '';
    const facetFields: LineItemColMeta[] = [];

    if (target && def) {
      const normalizedTarget = target.startsWith('@') ? target : `@${target}`;
      const targetAnn = def[normalizedTarget];
      const dataArr = unwrapAnnotationArray(targetAnn);
      for (const entry of dataArr) {
        const eRec = asRecord(entry);
        const field = extractExprField(eRec?.Value ?? entry);
        if (!field) continue;
        const fieldMeta = fields.find((f) => f.name === field);
        facetFields.push({
          field,
          label:
            (typeof eRec?.Label === 'string' && eRec.Label) ||
            fieldMeta?.label ||
            humanizeField(field),
        });
      }
    }

    facets.push({
      label,
      fields:
        facetFields.length > 0
          ? facetFields
          : lineItems.length > 0
          ? lineItems
          : fields.map((f) => ({ field: f.name, label: f.label })),
    });
  }

  // @UI.HeaderFacets & @UI.DataPoint (KPI header cards on Object Page)
  const headerDataPoints: DataPointMeta[] = [];
  const seenDpKeys = new Set<string>();
  const rawHeaderFacets = unwrapAnnotationArray(def?.['@UI.HeaderFacets']);
  if (def && rawHeaderFacets.length > 0) {
    for (const rawHf of rawHeaderFacets) {
      const hfRec = asRecord(rawHf);
      if (!hfRec) continue;
      const target = extractExprField(hfRec.Target) ?? '';
      if (!target) continue;
      const normalizedTarget = target.startsWith('@') ? target : `@${target}`;
      if (normalizedTarget.startsWith('@UI.DataPoint')) {
        const dp = extractDataPointMeta(normalizedTarget, def[normalizedTarget], fields);
        if (dp && !seenDpKeys.has(normalizedTarget)) {
          seenDpKeys.add(normalizedTarget);
          headerDataPoints.push(dp);
        }
      }
    }
  }
  if (def && headerDataPoints.length === 0) {
    for (const [k, v] of Object.entries(def)) {
      if (k === '@UI.DataPoint' || k.startsWith('@UI.DataPoint#')) {
        const dp = extractDataPointMeta(k, v, fields);
        if (dp && !seenDpKeys.has(k)) {
          seenDpKeys.add(k);
          headerDataPoints.push(dp);
        }
      }
    }
  }

  // @UI.Chart
  const chart = extractChartMeta(def, fields);

  const readOnly =
    def?.['@readonly'] === true ||
    (asRecord(def?.['@Capabilities.InsertRestrictions'])?.Insertable === false &&
      asRecord(def?.['@Capabilities.UpdateRestrictions'])?.Updatable === false &&
      asRecord(def?.['@Capabilities.DeleteRestrictions'])?.Deletable === false);

  return {
    fullName,
    shortName,
    servicePath,
    entityPath: `${servicePath}/${shortName}`,
    readOnly,
    keys,
    fields,
    headerInfo,
    lineItems,
    selectionFields,
    facets,
    headerDataPoints,
    chart,
  };
}

function parseJsonSafe(body: string, existing?: unknown): unknown {
  if (existing !== undefined) return existing;
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

function extractRows(payload: unknown): Record<string, unknown>[] {
  if (!payload) return [];
  if (Array.isArray(payload)) {
    return payload.filter((r): r is Record<string, unknown> => Boolean(asRecord(r)));
  }
  const rec = asRecord(payload);
  if (rec && Array.isArray(rec.value)) {
    return rec.value.filter((r): r is Record<string, unknown> => Boolean(asRecord(r)));
  }
  return [];
}

function formatKeyLiteral(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return `'${String(value ?? '').replace(/'/g, "''")}'`;
}

function buildRecordPath(meta: EntityPreviewMeta, row: Record<string, unknown>): string {
  const keys =
    meta.keys.length > 0
      ? meta.keys
      : ['ID', 'id'].filter((k) => row[k] !== undefined);
  if (keys.length === 1) {
    return `${meta.entityPath}(${formatKeyLiteral(row[keys[0]])})`;
  }
  if (keys.length > 1) {
    const seg = keys.map((k) => `${k}=${formatKeyLiteral(row[k])}`).join(',');
    return `${meta.entityPath}(${seg})`;
  }
  const firstKey = Object.keys(row).find((k) => !k.startsWith('@odata'));
  return firstKey ? `${meta.entityPath}(${formatKeyLiteral(row[firstKey])})` : meta.entityPath;
}

function coerceFieldValue(raw: string, fieldType?: string): unknown {
  const lower = (fieldType ?? '').toLowerCase();
  if (lower.includes('int')) {
    const n = Number.parseInt(raw, 10);
    return Number.isNaN(n) ? raw : n;
  }
  if (lower.includes('dec') || lower.includes('double') || lower.includes('float')) {
    const n = Number.parseFloat(raw);
    return Number.isNaN(n) ? raw : n;
  }
  if (lower.includes('bool')) {
    return raw.toLowerCase() === 'true' || raw === '1';
  }
  return raw;
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function buildDefaultXmlView(meta: EntityPreviewMeta): string {
  const cols =
    meta.lineItems.length > 0
      ? meta.lineItems
      : [
          { field: 'ID', label: 'ID' },
          { field: 'title', label: 'Title' },
        ];
  const columnXml = cols
    .map(
      (c) =>
        `        <Column><Text text="${escapeXmlAttr(c.label)}" /></Column>`
    )
    .join('\n');
  const cellXml = cols
    .map((c) => `            <Text text="{${escapeXmlAttr(c.field)}}" />`)
    .join('\n');

  return `<mvc:View xmlns:mvc="sap.ui.core.mvc" xmlns="sap.m">
  <App>
    <Page title="${escapeXmlAttr(meta.headerInfo.typeNamePlural)} — SAP Business AI Platform">
      <Table items="{/${escapeXmlAttr(meta.shortName)}}" growing="true" inset="false">
        <columns>
${columnXml}
        </columns>
        <items>
          <ColumnListItem>
            <cells>
${cellXml}
            </cells>
          </ColumnListItem>
        </items>
      </Table>
    </Page>
  </App>
</mvc:View>`;
}

/**
 * Generates a strict-CSP-safe HTML document for `<iframe sandbox="allow-scripts">`
 * containing:
 *  - a `postMessage` OData V4 interceptor (for both `fetch` and `XMLHttpRequest`)
 *  - a virtual AMD / static resource loader for workspace `webapp/` files
 *    (controllers, formatters, fragments, ext/, i18n properties, manifest.json, Component.js, CSS)
 *  - an OpenUI5 / SAPUI5 bootstrapper.
 * Zero `eval()`, zero `new Function()`.
 */
function buildUi5IframeSrcDoc(options: {
  bridgeToken: string;
  servicePath: string;
  meta: EntityPreviewMeta;
  files: Array<{ name: string; content: string }>;
}): string {
  const { bridgeToken, servicePath, meta, files } = options;

  const webappFiles = files.filter((f) => /^webapp\//i.test(f.name));
  const customViewFile = webappFiles.find((f) => /^webapp\/view\/.+\.view\.xml$/i.test(f.name));
  const manifestFile = webappFiles.find((f) => /^webapp\/manifest\.json$/i.test(f.name));
  const componentFile = webappFiles.find((f) => /^webapp\/Component\.js$/i.test(f.name));
  const i18nFile = webappFiles.find((f) => /^webapp\/i18n\/.+\.properties$/i.test(f.name));
  const cssFiles = webappFiles.filter((f) => /^webapp\/.*\.css$/i.test(f.name));

  let resolvedServicePath = servicePath;
  let appNamespace = 'sap.playground.app';
  if (manifestFile) {
    try {
      const mJson = JSON.parse(manifestFile.content) as Record<string, unknown>;
      const sapApp = asRecord(mJson['sap.app']);
      if (typeof sapApp?.id === 'string' && sapApp.id.trim()) {
        appNamespace = sapApp.id.trim();
      }
      const dataSources = asRecord(sapApp?.dataSources);
      const mainService = asRecord(dataSources?.mainService);
      if (typeof mainService?.uri === 'string' && mainService.uri.trim()) {
        resolvedServicePath = mainService.uri.replace(/\/+$/, '');
      }
    } catch {
      // Fallback to CSN service path
    }
  }

  // Build virtual file map keyed by normalized relative path under webapp/
  const virtualFiles: Record<string, string> = {};
  for (const wf of webappFiles) {
    const normalized = wf.name.replace(/^\/+/, '').replace(/^webapp\//i, '');
    if (normalized) {
      virtualFiles[normalized] = wf.content;
    }
  }

  const xmlDefinition = customViewFile?.content ?? buildDefaultXmlView(meta);
  const namespacePathPrefix = appNamespace.replace(/\./g, '/');
  const resourceRootsAttr = escapeXmlAttr(
    JSON.stringify({
      [appNamespace]: './webapp/',
      webapp: './webapp/',
    })
  );

  const inlineCssBlock = cssFiles
    .map((f) => f.content.replace(/<\/style/gi, '<\\/style'))
    .join('\n');

  const safeBundleJson = JSON.stringify({
    bridgeToken,
    servicePath: resolvedServicePath.endsWith('/') ? resolvedServicePath : `${resolvedServicePath}/`,
    xmlDefinition,
    entityName: meta.shortName,
    usingCustomView: Boolean(customViewFile),
    appNamespace,
    namespacePathPrefix,
    hasComponent: Boolean(componentFile),
    i18nBundlePath: i18nFile ? i18nFile.name.replace(/^webapp\//i, '') : null,
    virtualFiles,
  }).replace(/<\//g, '<\\/');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>SAPUI5 Live Preview</title>
  <style>
    html, body, #content { margin: 0; padding: 0; width: 100%; height: 100%; font-family: '72', sans-serif; background: #f5f6f7; }
    #boot-banner { padding: 14px 16px; font-size: 13px; color: #556b82; }
${inlineCssBlock}
  </style>
  <script id="sap-playground-bundle" type="application/json">${safeBundleJson}</script>
  <script>
    (function () {
      var bundleEl = document.getElementById('sap-playground-bundle');
      var cfg = JSON.parse(bundleEl ? bundleEl.textContent : '{}');
      var token = cfg.bridgeToken;
      var vfs = cfg.virtualFiles || Object.create(null);
      var nsPrefix = cfg.namespacePathPrefix || '';
      var pending = Object.create(null);
      var reqSeq = 0;

      function isODataUrl(url) {
        if (typeof url !== 'string') return false;
        return url.indexOf('/odata/v4/') !== -1 || url.indexOf(cfg.servicePath) === 0;
      }

      function normalizeODataPath(url) {
        var idx = url.indexOf('/odata/v4/');
        if (idx >= 0) return url.slice(idx);
        return url;
      }

      function guessMimeType(path) {
        var low = String(path || '').toLowerCase();
        if (low.endsWith('.js')) return 'application/javascript; charset=utf-8';
        if (low.endsWith('.json')) return 'application/json; charset=utf-8';
        if (low.endsWith('.xml')) return 'application/xml; charset=utf-8';
        if (low.endsWith('.properties')) return 'text/plain; charset=utf-8';
        if (low.endsWith('.css')) return 'text/css; charset=utf-8';
        if (low.endsWith('.html')) return 'text/html; charset=utf-8';
        return 'text/plain; charset=utf-8';
      }

      function resolveVirtualFile(rawUrl) {
        if (typeof rawUrl !== 'string' || !rawUrl) return null;
        if (/^https?:\\/\\//i.test(rawUrl) && rawUrl.indexOf('/webapp/') === -1) return null;
        var clean = rawUrl.split('?')[0].split('#')[0];
        var webappIdx = clean.indexOf('/webapp/');
        var rel = '';
        if (webappIdx >= 0) {
          rel = clean.slice(webappIdx + '/webapp/'.length);
        } else {
          rel = clean.replace(/^\\.\\//, '').replace(/^\\/+/, '').replace(/^webapp\\//i, '');
        }
        if (nsPrefix && rel.indexOf(nsPrefix + '/') === 0) {
          rel = rel.slice(nsPrefix.length + 1);
        }
        if (Object.prototype.hasOwnProperty.call(vfs, rel)) {
          return { path: rel, content: vfs[rel], contentType: guessMimeType(rel) };
        }
        // Fallback for localized SAPUI5 i18n bundles (e.g. i18n/i18n_en_US.properties -> i18n/i18n.properties)
        var i18nMatch = /^(.*\\/i18n|i18n)(?:_[A-Za-z0-9-]+)+\\.properties$/i.exec(rel);
        if (i18nMatch) {
          var baseI18n = i18nMatch[1] + '.properties';
          if (Object.prototype.hasOwnProperty.call(vfs, baseI18n)) {
            return { path: baseI18n, content: vfs[baseI18n], contentType: 'text/plain; charset=utf-8' };
          }
        }
        return null;
      }

      window.addEventListener('message', function (event) {
        var msg = event.data;
        if (!msg || msg.type !== 'ui5-odata-response' || msg.bridgeToken !== token) return;
        var entry = pending[msg.requestId];
        if (!entry) return;
        delete pending[msg.requestId];
        entry.resolve(msg);
      });

      function forwardToParent(method, url, body) {
        return new Promise(function (resolve) {
          var id = 'req-' + (++reqSeq);
          pending[id] = { resolve: resolve };
          window.parent.postMessage({
            type: 'ui5-odata-request',
            bridgeToken: token,
            requestId: id,
            method: (method || 'GET').toUpperCase(),
            path: normalizeODataPath(url),
            body: typeof body === 'string' ? body : undefined
          }, '*');
        });
      }

      // 1. Intercept window.fetch for virtual webapp/**/* assets and OData V4 calls
      var origFetch = window.fetch ? window.fetch.bind(window) : null;
      window.fetch = function (input, init) {
        var url = typeof input === 'string' ? input : (input && input.url ? input.url : '');
        var vFile = resolveVirtualFile(url);
        if (vFile) {
          return Promise.resolve(new Response(vFile.content, {
            status: 200,
            headers: { 'Content-Type': vFile.contentType }
          }));
        }
        if (!isODataUrl(url)) {
          return origFetch ? origFetch(input, init) : Promise.reject(new Error('Network unavailable'));
        }
        var method = (init && init.method) || (typeof input === 'object' && input && input.method) || 'GET';
        var body = init && typeof init.body === 'string' ? init.body : undefined;
        return forwardToParent(method, url, body).then(function (res) {
          var contentType = res.contentType || 'application/json; charset=utf-8';
          return new Response(res.body || '', {
            status: res.status || 200,
            headers: {
              'Content-Type': contentType,
              'OData-Version': '4.0'
            }
          });
        });
      };

      // 2. Intercept XMLHttpRequest for virtual webapp/**/* AMD modules and SAPUI5 ODataModel V4
      var OrigXHR = window.XMLHttpRequest;
      function BridgedXHR() {
        this._inner = new OrigXHR();
        this._bridged = false;
        this._virtualFile = null;
        this._async = true;
        this._method = 'GET';
        this._url = '';
        this._headers = {};
        this.readyState = 0;
        this.status = 0;
        this.statusText = '';
        this.responseText = '';
        this.response = '';
        this.responseXML = null;
        this.onreadystatechange = null;
        this.onload = null;
        this.onerror = null;
        this._listeners = {};
      }
      BridgedXHR.prototype.open = function (method, url, async) {
        this._method = method;
        this._url = String(url || '');
        this._async = async !== false;
        var vFile = resolveVirtualFile(this._url);
        if (vFile) {
          this._bridged = true;
          this._virtualFile = vFile;
          this.readyState = 1;
          return;
        }
        this._virtualFile = null;
        if (isODataUrl(this._url)) {
          this._bridged = true;
          this.readyState = 1;
          return;
        }
        this._bridged = false;
        return this._inner.open(method, url, this._async);
      };
      BridgedXHR.prototype.setRequestHeader = function (k, v) {
        if (this._bridged) {
          this._headers[k.toLowerCase()] = v;
          return;
        }
        return this._inner.setRequestHeader(k, v);
      };
      BridgedXHR.prototype.getResponseHeader = function (name) {
        if (!this._bridged) return this._inner.getResponseHeader(name);
        var key = String(name || '').toLowerCase();
        if (key === 'content-type') return this._resContentType || 'application/json; charset=utf-8';
        if (key === 'odata-version' && !this._virtualFile) return '4.0';
        return null;
      };
      BridgedXHR.prototype.getAllResponseHeaders = function () {
        if (!this._bridged) return this._inner.getAllResponseHeaders();
        var ct = this._resContentType || 'application/json; charset=utf-8';
        return this._virtualFile
          ? 'content-type: ' + ct + '\\r\\n'
          : 'content-type: ' + ct + '\\r\\nodata-version: 4.0\\r\\n';
      };
      BridgedXHR.prototype.addEventListener = function (type, fn) {
        if (!this._bridged) return this._inner.addEventListener(type, fn);
        if (!this._listeners[type]) this._listeners[type] = [];
        this._listeners[type].push(fn);
      };
      BridgedXHR.prototype.removeEventListener = function (type, fn) {
        if (!this._bridged) return this._inner.removeEventListener(type, fn);
        if (!this._listeners[type]) return;
        this._listeners[type] = this._listeners[type].filter(function (f) { return f !== fn; });
      };
      BridgedXHR.prototype.abort = function () {
        if (!this._bridged) return this._inner.abort();
      };
      BridgedXHR.prototype._finishResponse = function (status, bodyText, contentType) {
        this._resContentType = contentType || 'application/json; charset=utf-8';
        this.status = status || 200;
        this.statusText = this.status >= 200 && this.status < 300 ? 'OK' : 'Error';
        this.responseText = bodyText || '';
        this.response = this.responseText;
        if (this._resContentType.indexOf('xml') !== -1 && window.DOMParser) {
          try {
            this.responseXML = new DOMParser().parseFromString(this.responseText, 'application/xml');
          } catch (e) {
            this.responseXML = null;
          }
        }
        this.readyState = 4;
        if (this.onreadystatechange) this.onreadystatechange();
        if (this.onload) this.onload({ target: this });
        (this._listeners['load'] || []).forEach(function (fn) { fn({ target: this }); }, this);
        (this._listeners['loadend'] || []).forEach(function (fn) { fn({ target: this }); }, this);
      };
      BridgedXHR.prototype.send = function (body) {
        var self = this;
        if (this._virtualFile) {
          var vf = this._virtualFile;
          if (!this._async) {
            self._finishResponse(200, vf.content, vf.contentType);
            return;
          }
          Promise.resolve().then(function () {
            self._finishResponse(200, vf.content, vf.contentType);
          });
          return;
        }
        if (!this._bridged) {
          this._inner.onreadystatechange = function () {
            self.readyState = self._inner.readyState;
            self.status = self._inner.status;
            self.statusText = self._inner.statusText;
            self.responseText = self._inner.responseText;
            self.response = self._inner.response;
            self.responseXML = self._inner.responseXML;
            if (self.onreadystatechange) self.onreadystatechange();
          };
          this._inner.onload = function (ev) { if (self.onload) self.onload(ev); };
          this._inner.onerror = function (ev) { if (self.onerror) self.onerror(ev); };
          return this._inner.send(body);
        }
        forwardToParent(this._method, this._url, typeof body === 'string' ? body : undefined).then(function (res) {
          self._finishResponse(res.status || 200, res.body || '', res.contentType || 'application/json; charset=utf-8');
        });
      };
      window.XMLHttpRequest = BridgedXHR;
    })();
  </script>
  <script
    id="sap-ui-bootstrap"
    src="https://ui5.sap.com/resources/sap-ui-core.js"
    data-sap-ui-theme="sap_horizon"
    data-sap-ui-libs="sap.m,sap.ui.core"
    data-sap-ui-async="true"
    data-sap-ui-compatVersion="edge"
    data-sap-ui-resourceroots="${resourceRootsAttr}"
  ></script>
</head>
<body class="sapUiBody">
  <div id="content">
    <div id="boot-banner">Bootstrapping SAPUI5 runtime and connecting OData V4 postMessage bridge…</div>
  </div>
  <script>
    (function () {
      var bundleEl = document.getElementById('sap-playground-bundle');
      var cfg = JSON.parse(bundleEl ? bundleEl.textContent : '{}');

      function mountXmlView(XMLView, ODataModel, ResourceModel) {
        var model = new ODataModel({
          serviceUrl: cfg.servicePath,
          synchronizationMode: 'None',
          autoExpandSelect: true
        });
        XMLView.create({ definition: cfg.xmlDefinition }).then(function (view) {
          view.setModel(model);
          if (cfg.i18nBundlePath && ResourceModel) {
            try {
              view.setModel(new ResourceModel({ bundleUrl: './webapp/' + cfg.i18nBundlePath }), 'i18n');
            } catch (e) {
              // Optional i18n bundle fallback
            }
          }
          var host = document.getElementById('content');
          if (host) host.textContent = '';
          view.placeAt('content');
        }).catch(function (err) {
          var host = document.getElementById('content');
          if (host) host.textContent = 'SAPUI5 View Error: ' + (err && err.message ? err.message : String(err));
        });
      }

      function startUi5() {
        if (!window.sap || !window.sap.ui || !window.sap.ui.getCore) {
          var banner = document.getElementById('boot-banner');
          if (banner) {
            banner.textContent = 'Unable to load OpenUI5/SAPUI5 from https://ui5.sap.com (offline or blocked). Switch to Fiori Elements Auto-Preview for zero-network preview.';
          }
          return;
        }
        window.sap.ui.require([
          'sap/ui/core/mvc/XMLView',
          'sap/ui/model/odata/v4/ODataModel',
          'sap/ui/model/resource/ResourceModel',
          'sap/ui/core/ComponentContainer'
        ], function (XMLView, ODataModel, ResourceModel, ComponentContainer) {
          if (cfg.hasComponent && cfg.appNamespace && ComponentContainer) {
            try {
              var container = new ComponentContainer({
                name: cfg.appNamespace,
                async: true,
                manifest: true,
                height: '100%'
              });
              var host = document.getElementById('content');
              if (host) host.textContent = '';
              container.placeAt('content');
              return;
            } catch (e) {
              // Fall back to direct XMLView bootstrap
            }
          }
          mountXmlView(XMLView, ODataModel, ResourceModel);
        });
      }

      if (window.sap && window.sap.ui && window.sap.ui.getCore) {
        window.sap.ui.getCore().attachInit(startUi5);
      } else {
        window.addEventListener('load', function () {
          if (window.sap && window.sap.ui && window.sap.ui.getCore) {
            window.sap.ui.getCore().attachInit(startUi5);
          } else {
            startUi5();
          }
        });
      }
    })();
  </script>
</body>
</html>`;
}

const CHART_PALETTE = ['#0070f2', '#188918', '#e76500', '#7858ff', '#046c7a', '#d20a0a', '#5d36ff', '#0057d2'];

function criticalityColor(code?: number): string {
  if (code === 1) return 'var(--ide-negative)';
  if (code === 2) return '#e76500';
  if (code === 3) return 'var(--ide-positive)';
  return 'var(--ide-brand)';
}

function resolveRowCriticality(dp: DataPointMeta, row: Record<string, unknown>): number | undefined {
  if (dp.criticalityLiteral !== undefined) return dp.criticalityLiteral;
  if (dp.criticalityField) {
    const raw = Number(row[dp.criticalityField]);
    if (Number.isFinite(raw)) return raw;
  }
  return undefined;
}

function FioriUiChartCard({
  chart,
  rows,
}: {
  chart: ChartAnnotationMeta;
  rows: Record<string, unknown>[];
}) {
  const series = useMemo(() => {
    const buckets = new Map<string, number>();
    for (const row of rows) {
      const dimRaw = row[chart.dimensionField];
      const label = dimRaw === undefined || dimRaw === null || dimRaw === '' ? '(empty)' : String(dimRaw);
      const valRaw = Number(row[chart.measureField]);
      const val = Number.isFinite(valRaw) ? valRaw : 1;
      buckets.set(label, (buckets.get(label) ?? 0) + val);
    }
    return Array.from(buckets.entries())
      .map(([label, value]) => ({ label, value }))
      .slice(0, 8);
  }, [chart.dimensionField, chart.measureField, rows]);

  if (series.length === 0) return null;

  const total = series.reduce((acc, s) => acc + Math.max(0, s.value), 0);
  const maxVal = Math.max(...series.map((s) => Math.abs(s.value)), 1);

  return (
    <div className="ide-section-card" data-testid="fiori-ui-chart" style={{ marginBottom: 10 }}>
      <div className="ide-section-title">
        <span>{chart.title}</span>
        <Tag design="Information" hideStateIcon>
          @UI.Chart · {chart.chartType === 'donut' ? 'Donut' : 'Bar'}
        </Tag>
      </div>
      {chart.description && (
        <div style={{ fontSize: 11.5, color: 'var(--ide-muted)', marginBottom: 6 }}>
          {chart.description}
        </div>
      )}
      {chart.chartType === 'donut' ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
          <svg
            width="140"
            height="140"
            viewBox="0 0 140 140"
            role="img"
            aria-label={chart.title}
            data-testid="fiori-ui-chart-svg"
          >
            {(() => {
              const r = 46;
              const circ = 2 * Math.PI * r;
              let accOffset = 0;
              return series.map((item, idx) => {
                const frac = total > 0 ? Math.max(0, item.value) / total : 1 / series.length;
                const dash = frac * circ;
                const offset = -accOffset;
                accOffset += dash;
                return (
                  <circle
                    key={item.label}
                    cx="70"
                    cy="70"
                    r={r}
                    fill="none"
                    stroke={CHART_PALETTE[idx % CHART_PALETTE.length]}
                    strokeWidth="22"
                    strokeDasharray={`${dash.toFixed(2)} ${(circ - dash).toFixed(2)}`}
                    strokeDashoffset={offset.toFixed(2)}
                    transform="rotate(-90 70 70)"
                  />
                );
              });
            })()}
            <text
              x="70"
              y="68"
              textAnchor="middle"
              fontSize="13"
              fontWeight="700"
              fill="currentColor"
            >
              {Math.round(total * 100) / 100}
            </text>
            <text
              x="70"
              y="83"
              textAnchor="middle"
              fontSize="9.5"
              fill="var(--ide-muted, #6a6d70)"
            >
              {humanizeField(chart.measureField)}
            </text>
          </svg>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
            {series.map((item, idx) => (
              <div key={item.label} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span
                  aria-hidden="true"
                  style={{
                    width: 10,
                    height: 10,
                    borderRadius: 2,
                    background: CHART_PALETTE[idx % CHART_PALETTE.length],
                    display: 'inline-block',
                  }}
                />
                <span>{item.label}</span>
                <strong style={{ fontFamily: 'var(--ide-mono)', marginLeft: 4 }}>
                  {Math.round(item.value * 100) / 100}
                </strong>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <svg
          width="100%"
          height={Math.max(110, series.length * 26 + 24)}
          viewBox={`0 0 460 ${Math.max(110, series.length * 26 + 24)}`}
          role="img"
          aria-label={chart.title}
          data-testid="fiori-ui-chart-svg"
          style={{ display: 'block', maxWidth: 560 }}
        >
          {series.map((item, idx) => {
            const y = 12 + idx * 26;
            const barW = Math.max(4, (Math.abs(item.value) / maxVal) * 240);
            const displayLabel =
              item.label.length > 20 ? `${item.label.slice(0, 19)}…` : item.label;
            return (
              <g key={item.label}>
                <text
                  x="132"
                  y={y + 13}
                  textAnchor="end"
                  fontSize="11"
                  fill="currentColor"
                >
                  {displayLabel}
                </text>
                <rect
                  x="140"
                  y={y + 2}
                  width={barW}
                  height="16"
                  rx="3"
                  fill={CHART_PALETTE[idx % CHART_PALETTE.length]}
                />
                <text
                  x={146 + barW}
                  y={y + 14}
                  fontSize="11"
                  fontFamily="monospace"
                  fill="currentColor"
                >
                  {Math.round(item.value * 100) / 100}
                </text>
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}

function statusTagDesign(status: number): 'Positive' | 'Critical' | 'Negative' | 'Information' {
  if (status >= 200 && status < 300) return 'Positive';
  if (status >= 400 && status < 500) return 'Critical';
  if (status >= 500) return 'Negative';
  return 'Information';
}

export function Ui5LivePreview({ files, entities, csn, onODataRequest }: Ui5LivePreviewProps) {
  const servicePath = useMemo(() => inferServiceBasePath(csn, files), [csn, files]);

  const discoveredEntities = useMemo(() => {
    if (entities.length > 0) return entities;
    const defs = asRecord(csn?.definitions) ?? csn;
    if (!defs) return [];
    return Object.entries(defs)
      .filter(([, v]) => asRecord(v)?.kind === 'entity')
      .map(([k]) => k.split('.').pop() ?? k);
  }, [entities, csn]);

  const [selectedEntity, setSelectedEntity] = useState<string>(discoveredEntities[0] ?? '');
  const [previewMode, setPreviewMode] = useState<'fiori-elements' | 'sapui5-iframe'>('fiori-elements');
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [loading, setLoading] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);

  // List Report filter & sort state
  const [searchQuery, setSearchQuery] = useState('');
  const [fieldFilters, setFieldFilters] = useState<Record<string, string>>({});
  const [sortState, setSortState] = useState<{ field: string; dir: 'asc' | 'desc' } | null>(null);

  // Object Page drill-down & inline edit state
  const [selectedRow, setSelectedRow] = useState<Record<string, unknown> | null>(null);
  const [editingObjectPage, setEditingObjectPage] = useState(false);
  const [editDraft, setEditDraft] = useState<Record<string, string>>({});

  // Create Dialog state
  const [createOpen, setCreateOpen] = useState(false);
  const [createDraft, setCreateDraft] = useState<Record<string, string>>({});

  // Sandboxed iframe state
  const [iframeKey, setIframeKey] = useState(0);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const bridgeTokenRef = useRef(generateBridgeToken());

  // @Common.ValueList fetched options keyed by collectionPath
  const [valueListCollections, setValueListCollections] = useState<
    Record<string, Record<string, unknown>[]>
  >({});

  // Live OData request log strip
  const [requestLogs, setRequestLogs] = useState<ODataLogEntry[]>([]);
  const logSeqRef = useRef(0);

  useEffect(() => {
    if (discoveredEntities.length === 0) return;
    if (!selectedEntity || !discoveredEntities.includes(selectedEntity)) {
      setSelectedEntity(discoveredEntities[0]);
      setSelectedRow(null);
      setEditingObjectPage(false);
    }
  }, [discoveredEntities, selectedEntity]);

  const activeEntityName = selectedEntity || discoveredEntities[0] || '';

  const entityMeta = useMemo(
    () => extractEntityMeta(activeEntityName || 'Entity', csn, servicePath),
    [activeEntityName, csn, servicePath]
  );

  const webappFiles = useMemo(
    () => files.filter((f) => /^webapp\//i.test(f.name)),
    [files]
  );

  const trackedODataRequest = useCallback(
    async (
      req: { method: string; path: string; body?: string },
      source: 'fiori' | 'iframe'
    ): Promise<{ status: number; body: string; json?: unknown }> => {
      const started = performance.now();
      const res = await onODataRequest(req);
      const durationMs = Math.max(1, Math.round(performance.now() - started));
      const now = new Date();
      const time = now.toTimeString().slice(0, 8);
      setRequestLogs((prev) => [
        {
          id: ++logSeqRef.current,
          time,
          method: req.method.toUpperCase(),
          path: req.path,
          status: res.status,
          durationMs,
          source,
        },
        ...prev.slice(0, 29),
      ]);
      return res;
    },
    [onODataRequest]
  );

  const fetchEntityRows = useCallback(async () => {
    if (!activeEntityName) {
      setRows([]);
      return;
    }
    setLoading(true);
    setBannerError(null);
    try {
      const res = await trackedODataRequest(
        { method: 'GET', path: entityMeta.entityPath },
        'fiori'
      );
      const parsed = parseJsonSafe(res.body, res.json);
      if (res.status >= 200 && res.status < 300) {
        setRows(extractRows(parsed));
      } else {
        const errMsg =
          asRecord(asRecord(parsed)?.error)?.message ??
          (res.body || `OData request failed with HTTP ${res.status}`);
        setBannerError(String(errMsg));
        setRows([]);
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [activeEntityName, entityMeta.entityPath, trackedODataRequest]);

  useEffect(() => {
    if (previewMode === 'fiori-elements' && activeEntityName) {
      void fetchEntityRows();
    }
  }, [previewMode, activeEntityName, fetchEntityRows]);

  // Fetch @Common.ValueList collections for dropdowns in filter bar and forms
  useEffect(() => {
    if (previewMode !== 'fiori-elements') return;
    const collections = Array.from(
      new Set(
        entityMeta.fields
          .map((f) => f.valueList?.collectionPath)
          .filter((cp): cp is string => Boolean(cp))
      )
    );
    if (collections.length === 0) return;

    let cancelled = false;
    void (async () => {
      for (const cp of collections) {
        try {
          const path = cp.startsWith('/') ? cp : `${servicePath}/${cp}`;
          const res = await onODataRequest({ method: 'GET', path });
          if (cancelled) return;
          if (res.status >= 200 && res.status < 300) {
            const parsed = parseJsonSafe(res.body, res.json);
            const colRows = extractRows(parsed);
            setValueListCollections((prev) => ({ ...prev, [cp]: colRows }));
          }
        } catch {
          // Non-fatal: falls back to distinct values from current entity rows
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [previewMode, entityMeta.fields, servicePath, onODataRequest]);

  // Parent window postMessage bridge for Sandboxed SAPUI5 <iframe>
  useEffect(() => {
    if (previewMode !== 'sapui5-iframe') return;
    const handleMessage = async (event: MessageEvent) => {
      const iframeWindow = iframeRef.current?.contentWindow;
      if (!iframeWindow || event.source !== iframeWindow) return;
      const msg = asRecord(event.data);
      if (
        !msg ||
        msg.type !== 'ui5-odata-request' ||
        msg.bridgeToken !== bridgeTokenRef.current
      ) {
        return;
      }
      const requestId = String(msg.requestId ?? '');
      const method = String(msg.method ?? 'GET');
      const path = String(msg.path ?? '');
      const body = typeof msg.body === 'string' ? msg.body : undefined;

      try {
        const res = await trackedODataRequest({ method, path, body }, 'iframe');
        const isXml = path.includes('$metadata') || res.body.trimStart().startsWith('<');
        iframeWindow.postMessage(
          {
            type: 'ui5-odata-response',
            bridgeToken: bridgeTokenRef.current,
            requestId,
            status: res.status,
            body: res.body || (res.json !== undefined ? JSON.stringify(res.json) : ''),
            contentType: isXml
              ? 'application/xml; charset=utf-8'
              : 'application/json; charset=utf-8',
          },
          '*'
        );
      } catch (err) {
        iframeWindow.postMessage(
          {
            type: 'ui5-odata-response',
            bridgeToken: bridgeTokenRef.current,
            requestId,
            status: 500,
            body: JSON.stringify({
              error: { message: err instanceof Error ? err.message : String(err) },
            }),
            contentType: 'application/json; charset=utf-8',
          },
          '*'
        );
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [previewMode, trackedODataRequest]);

  // Determine effective table columns (from @UI.LineItem, entity fields, or live row keys)
  const effectiveColumns = useMemo<LineItemColMeta[]>(() => {
    if (entityMeta.lineItems.length > 0) return entityMeta.lineItems;
    const keys = new Set<string>();
    for (const r of rows) {
      for (const k of Object.keys(r)) {
        if (!k.startsWith('@odata')) keys.add(k);
      }
    }
    return Array.from(keys).map((k) => ({ field: k, label: humanizeField(k) }));
  }, [entityMeta.lineItems, rows]);

  const effectiveSelectionFields = useMemo(() => {
    if (entityMeta.selectionFields.length > 0) return entityMeta.selectionFields;
    return effectiveColumns
      .map((c) => c.field)
      .filter((f) => !entityMeta.keys.includes(f))
      .slice(0, 2);
  }, [entityMeta.selectionFields, entityMeta.keys, effectiveColumns]);

  const effectiveFieldsForForm = useMemo<EntityFieldMeta[]>(() => {
    if (entityMeta.fields.length > 0) return entityMeta.fields;
    return effectiveColumns.map((c) => ({
      name: c.field,
      label: c.label,
      type: typeof rows[0]?.[c.field] === 'number' ? 'Integer' : 'String',
      isKey: c.field === 'ID' || c.field === 'id',
    }));
  }, [entityMeta.fields, effectiveColumns, rows]);

  const valueListOptionsByField = useMemo<
    Record<string, Array<{ value: string; label: string }>>
  >(() => {
    const map: Record<string, Array<{ value: string; label: string }>> = {};
    for (const f of effectiveFieldsForForm) {
      if (!f.valueList) continue;
      const seen = new Map<string, string>();
      const colRows = valueListCollections[f.valueList.collectionPath] ?? [];
      for (const r of colRows) {
        const rawVal = r[f.valueList.valueProperty] ?? r[f.name] ?? r.ID ?? r.code;
        if (rawVal === undefined || rawVal === null || String(rawVal).trim() === '') continue;
        const valStr = String(rawVal);
        const dispRaw = f.valueList.displayProperty ? r[f.valueList.displayProperty] : undefined;
        const label =
          dispRaw !== undefined && dispRaw !== null && String(dispRaw) !== valStr
            ? `${valStr} — ${String(dispRaw)}`
            : valStr;
        if (!seen.has(valStr)) seen.set(valStr, label);
      }
      // Also include distinct values from live rows as fallback
      for (const r of rows) {
        const rawVal = r[f.name];
        if (rawVal === undefined || rawVal === null || String(rawVal).trim() === '') continue;
        const valStr = String(rawVal);
        if (!seen.has(valStr)) seen.set(valStr, valStr);
      }
      map[f.name] = Array.from(seen.entries()).map(([value, label]) => ({ value, label }));
    }
    return map;
  }, [effectiveFieldsForForm, valueListCollections, rows]);

  const filteredAndSortedRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = rows.filter((row) => {
      if (q) {
        const anyMatch = effectiveColumns.some((col) =>
          String(row[col.field] ?? '')
            .toLowerCase()
            .includes(q)
        );
        if (!anyMatch) return false;
      }
      for (const [field, fVal] of Object.entries(fieldFilters)) {
        const trimmed = fVal.trim().toLowerCase();
        if (!trimmed) continue;
        if (
          !String(row[field] ?? '')
            .toLowerCase()
            .includes(trimmed)
        ) {
          return false;
        }
      }
      return true;
    });

    if (!sortState) return filtered;
    const { field, dir } = sortState;
    return [...filtered].sort((a, b) => {
      const av = a[field];
      const bv = b[field];
      if (typeof av === 'number' && typeof bv === 'number') {
        return dir === 'asc' ? av - bv : bv - av;
      }
      const as = String(av ?? '');
      const bs = String(bv ?? '');
      return dir === 'asc' ? as.localeCompare(bs) : bs.localeCompare(as);
    });
  }, [rows, searchQuery, fieldFilters, sortState, effectiveColumns]);

  const toggleSort = (field: string) => {
    setSortState((prev) => {
      if (!prev || prev.field !== field) return { field, dir: 'asc' };
      if (prev.dir === 'asc') return { field, dir: 'desc' };
      return null;
    });
  };

  const openObjectPage = (row: Record<string, unknown>, startInEdit = false) => {
    setSelectedRow(row);
    setBannerError(null);
    setBannerSuccess(null);
    const draft: Record<string, string> = {};
    for (const f of effectiveFieldsForForm) {
      draft[f.name] = row[f.name] === undefined || row[f.name] === null ? '' : String(row[f.name]);
    }
    setEditDraft(draft);
    setEditingObjectPage(entityMeta.readOnly ? false : startInEdit);
  };

  const handleOpenCreate = () => {
    if (entityMeta.readOnly) return;
    const initial: Record<string, string> = {};
    for (const f of effectiveFieldsForForm) {
      initial[f.name] = '';
    }
    setCreateDraft(initial);
    setBannerError(null);
    setBannerSuccess(null);
    setCreateOpen(true);
  };

  const handleCreateSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (entityMeta.readOnly) return;
    const payload: Record<string, unknown> = {};
    for (const f of effectiveFieldsForForm) {
      const raw = createDraft[f.name] ?? '';
      if (raw.trim() === '') continue;
      payload[f.name] = coerceFieldValue(raw, f.type);
    }
    setLoading(true);
    setBannerError(null);
    try {
      const res = await trackedODataRequest(
        {
          method: 'POST',
          path: entityMeta.entityPath,
          body: JSON.stringify(payload),
        },
        'fiori'
      );
      if (res.status >= 200 && res.status < 300) {
        setCreateOpen(false);
        setBannerSuccess(`Created ${entityMeta.headerInfo.typeName} (HTTP ${res.status}).`);
        await fetchEntityRows();
      } else {
        setBannerError(`Create failed (HTTP ${res.status}): ${res.body}`);
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedRow || entityMeta.readOnly) return;
    const payload: Record<string, unknown> = {};
    for (const f of effectiveFieldsForForm) {
      if (f.isKey) continue;
      const raw = editDraft[f.name] ?? '';
      payload[f.name] = coerceFieldValue(raw, f.type);
    }
    const targetPath = buildRecordPath(entityMeta, selectedRow);
    setLoading(true);
    setBannerError(null);
    try {
      const res = await trackedODataRequest(
        {
          method: 'PATCH',
          path: targetPath,
          body: JSON.stringify(payload),
        },
        'fiori'
      );
      if (res.status >= 200 && res.status < 300) {
        const updatedRow = { ...selectedRow, ...payload };
        setSelectedRow(updatedRow);
        setEditingObjectPage(false);
        setBannerSuccess(`Saved changes to ${targetPath} (HTTP ${res.status}).`);
        await fetchEntityRows();
      } else {
        setBannerError(`Update failed (HTTP ${res.status}): ${res.body}`);
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteRow = async (row: Record<string, unknown>) => {
    if (entityMeta.readOnly) return;
    const targetPath = buildRecordPath(entityMeta, row);
    setLoading(true);
    setBannerError(null);
    try {
      const res = await trackedODataRequest({ method: 'DELETE', path: targetPath }, 'fiori');
      if (res.status >= 200 && res.status < 300) {
        if (selectedRow === row) {
          setSelectedRow(null);
          setEditingObjectPage(false);
        }
        setBannerSuccess(`Deleted ${targetPath} (HTTP ${res.status}).`);
        await fetchEntityRows();
      } else {
        setBannerError(`Delete failed (HTTP ${res.status}): ${res.body}`);
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const iframeSrcDoc = useMemo(
    () =>
      buildUi5IframeSrcDoc({
        bridgeToken: bridgeTokenRef.current,
        servicePath,
        meta: entityMeta,
        files,
      }),
    [servicePath, entityMeta, files]
  );

  const objectPageTitle = selectedRow
    ? String(
        (entityMeta.headerInfo.titleField && selectedRow[entityMeta.headerInfo.titleField]) ||
          selectedRow.title ||
          selectedRow.name ||
          selectedRow[entityMeta.keys[0] ?? 'ID'] ||
          entityMeta.headerInfo.typeName
      )
    : '';

  const objectPageDesc = selectedRow
    ? String(
        (entityMeta.headerInfo.descriptionField &&
          selectedRow[entityMeta.headerInfo.descriptionField]) ||
          selectedRow.author ||
          selectedRow.description ||
          ''
      )
    : '';

  const objectPageFacets: FacetMeta[] =
    entityMeta.facets.length > 0
      ? entityMeta.facets
      : [
          {
            label: 'General Information',
            fields: effectiveFieldsForForm.map((f) => ({ field: f.name, label: f.label })),
          },
        ];

  const shellStyle: CSSProperties = {
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
    minHeight: 320,
    border: '1px solid var(--ide-border)',
    borderRadius: 8,
    overflow: 'hidden',
    background: 'var(--ide-surface)',
    color: 'var(--ide-text)',
  };

  const topBarStyle: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    padding: '7px 12px',
    background: 'var(--ide-surface-subtle)',
    borderBottom: '1px solid var(--ide-border)',
    flexWrap: 'wrap',
  };

  return (
    <section
      style={shellStyle}
      aria-label="SAPUI5 & Fiori Elements Live Preview"
      data-testid="ui5-live-preview"
    >
      {/* Top Preview Controls Bar */}
      <div style={topBarStyle}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="ide-chip"
            data-testid="mode-fiori-elements"
            onClick={() => setPreviewMode('fiori-elements')}
            style={
              previewMode === 'fiori-elements'
                ? {
                    borderColor: 'var(--ide-brand)',
                    color: 'var(--ide-brand)',
                    fontWeight: 700,
                    background: 'var(--ide-active-line)',
                  }
                : undefined
            }
          >
            Fiori Elements Auto-Preview
          </button>
          <button
            type="button"
            className="ide-chip"
            data-testid="mode-sapui5-iframe"
            onClick={() => setPreviewMode('sapui5-iframe')}
            style={
              previewMode === 'sapui5-iframe'
                ? {
                    borderColor: 'var(--ide-brand)',
                    color: 'var(--ide-brand)',
                    fontWeight: 700,
                    background: 'var(--ide-active-line)',
                  }
                : undefined
            }
          >
            SAPUI5 Sandbox (iframe)
            {webappFiles.length > 0 ? ` · ${webappFiles.length} webapp` : ''}
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <label
            htmlFor="ui5-entity-select"
            style={{ fontSize: 11.5, color: 'var(--ide-muted)', fontWeight: 600 }}
          >
            Entity:
          </label>
          <select
            id="ui5-entity-select"
            aria-label="Select OData Entity"
            data-testid="ui5-entity-select"
            value={activeEntityName}
            onChange={(e) => {
              setSelectedEntity(e.target.value);
              setSelectedRow(null);
              setEditingObjectPage(false);
              setCreateOpen(false);
            }}
            style={{
              padding: '4px 8px',
              borderRadius: 5,
              border: '1px solid var(--ide-border)',
              background: 'var(--ide-editor-bg)',
              color: 'var(--ide-text)',
              fontFamily: 'var(--ide-mono)',
              fontSize: 12,
            }}
          >
            {discoveredEntities.length === 0 ? (
              <option value="">(no entities)</option>
            ) : (
              discoveredEntities.map((ent) => (
                <option key={ent} value={ent}>
                  {ent}
                </option>
              ))
            )}
          </select>

          <Button
            design="Default"
            disabled={loading}
            data-testid="ui5-refresh-btn"
            onClick={() => {
              if (previewMode === 'fiori-elements') {
                void fetchEntityRows();
              } else {
                setIframeKey((k) => k + 1);
              }
            }}
          >
            ↻ Refresh
          </Button>
        </div>
      </div>

      {/* Main Preview Viewport */}
      <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: previewMode === 'fiori-elements' ? 12 : 0 }}>
        {previewMode === 'fiori-elements' ? (
          <div data-testid="fiori-elements-pane">
            {bannerError && (
              <div
                role="alert"
                style={{
                  padding: '8px 10px',
                  marginBottom: 10,
                  borderRadius: 6,
                  border: '1px solid var(--ide-negative)',
                  background: 'rgba(204, 25, 25, 0.08)',
                  color: 'var(--ide-negative)',
                  fontSize: 12,
                }}
              >
                {bannerError}
              </div>
            )}

            {bannerSuccess && (
              <div
                style={{
                  padding: '7px 10px',
                  marginBottom: 10,
                  borderRadius: 6,
                  border: '1px solid var(--ide-positive)',
                  background: 'rgba(24, 137, 24, 0.08)',
                  color: 'var(--ide-positive)',
                  fontSize: 12,
                }}
              >
                {bannerSuccess}
              </div>
            )}

            {!activeEntityName ? (
              <div style={{ color: 'var(--ide-muted)', fontSize: 12.5, padding: 16 }}>
                Run or compile a CAP service on SAP Business AI Platform to preview its OData V4
                entities.
              </div>
            ) : selectedRow ? (
              /* ─── SAP Fiori Elements Object Page ─── */
              <div data-testid="fiori-object-page">
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    marginBottom: 10,
                    flexWrap: 'wrap',
                  }}
                >
                  <Button
                    design="Transparent"
                    data-testid="fiori-back-to-list"
                    onClick={() => {
                      setSelectedRow(null);
                      setEditingObjectPage(false);
                    }}
                  >
                    ← Back to {entityMeta.headerInfo.typeNamePlural}
                  </Button>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {entityMeta.readOnly && (
                      <Tag design="Neutral" hideStateIcon data-testid="fiori-readonly-badge">
                        Read-Only Entity
                      </Tag>
                    )}
                    {!editingObjectPage ? (
                      <Button
                        design="Emphasized"
                        disabled={entityMeta.readOnly || loading}
                        data-testid="fiori-object-edit-btn"
                        onClick={() => openObjectPage(selectedRow, true)}
                      >
                        Edit
                      </Button>
                    ) : (
                      <Button
                        design="Transparent"
                        onClick={() => setEditingObjectPage(false)}
                      >
                        Cancel
                      </Button>
                    )}
                    <Button
                      design="Negative"
                      disabled={entityMeta.readOnly || loading}
                      data-testid="fiori-object-delete-btn"
                      onClick={() => void handleDeleteRow(selectedRow)}
                    >
                      Delete
                    </Button>
                  </div>
                </div>

                {/* Dynamic Object Page Header (@UI.HeaderInfo) */}
                <div className="ide-section-card" style={{ borderLeft: '4px solid var(--ide-brand)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                    <Tag design="Information" hideStateIcon>
                      {entityMeta.headerInfo.typeName}
                    </Tag>
                    <span
                      style={{
                        fontFamily: 'var(--ide-mono)',
                        fontSize: 11.5,
                        color: 'var(--ide-muted)',
                      }}
                    >
                      {buildRecordPath(entityMeta, selectedRow)}
                    </span>
                  </div>
                  <h3 style={{ margin: '2px 0', fontSize: 17 }}>{objectPageTitle}</h3>
                  {objectPageDesc && (
                    <div style={{ fontSize: 12.5, color: 'var(--ide-muted)' }}>{objectPageDesc}</div>
                  )}

                  {/* KPI Header Cards (@UI.HeaderFacets / @UI.DataPoint) */}
                  {entityMeta.headerDataPoints.length > 0 && (
                    <div
                      data-testid="fiori-header-kpis"
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))',
                        gap: 8,
                        marginTop: 10,
                      }}
                    >
                      {entityMeta.headerDataPoints.map((dp) => {
                        const rawVal = selectedRow[dp.valueField];
                        const numVal = Number(rawVal);
                        const hasNum = rawVal !== undefined && rawVal !== null && Number.isFinite(numVal);
                        const accent = criticalityColor(resolveRowCriticality(dp, selectedRow));
                        const pct =
                          hasNum && dp.targetValue && dp.targetValue > 0
                            ? Math.max(0, Math.min(100, Math.round((numVal / dp.targetValue) * 100)))
                            : null;
                        return (
                          <div
                            key={dp.id}
                            data-testid={`fiori-kpi-${dp.valueField}`}
                            style={{
                              padding: '8px 10px',
                              borderRadius: 6,
                              background: 'var(--ide-surface)',
                              border: '1px solid var(--ide-border)',
                              borderTop: `3px solid ${accent}`,
                            }}
                          >
                            <div style={{ fontSize: 11, color: 'var(--ide-muted)', fontWeight: 600 }}>
                              {dp.title}
                            </div>
                            <div
                              style={{
                                marginTop: 3,
                                fontSize: 18,
                                fontWeight: 700,
                                fontFamily: 'var(--ide-mono)',
                                color: accent,
                              }}
                            >
                              {rawVal === undefined || rawVal === null ? '—' : String(rawVal)}
                              {dp.targetValue !== undefined && (
                                <span
                                  style={{
                                    fontSize: 11,
                                    fontWeight: 500,
                                    color: 'var(--ide-muted)',
                                    marginLeft: 4,
                                  }}
                                >
                                  / {dp.targetValue}
                                </span>
                              )}
                            </div>
                            {dp.visualization === 'Rating' && hasNum && (
                              <div
                                aria-label={`Rating ${numVal} of ${dp.targetValue ?? 5}`}
                                style={{ fontSize: 12, color: '#e76500', marginTop: 2 }}
                              >
                                {'★'.repeat(Math.max(0, Math.min(5, Math.round(numVal))))}
                                {'☆'.repeat(Math.max(0, 5 - Math.max(0, Math.min(5, Math.round(numVal)))))}
                              </div>
                            )}
                            {pct !== null && dp.visualization !== 'Rating' && (
                              <div
                                style={{
                                  marginTop: 5,
                                  height: 5,
                                  borderRadius: 3,
                                  background: 'var(--ide-border)',
                                  overflow: 'hidden',
                                }}
                              >
                                <div
                                  style={{
                                    width: `${pct}%`,
                                    height: '100%',
                                    background: accent,
                                  }}
                                />
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Object Page Facet Sections (@UI.Facets) */}
                {editingObjectPage ? (
                  <form onSubmit={(e) => void handleSaveEdit(e)} className="ide-section-card">
                    <div className="ide-section-title">
                      <span>Edit {entityMeta.headerInfo.typeName} (PATCH)</span>
                    </div>
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))',
                        gap: 10,
                      }}
                    >
                      {effectiveFieldsForForm.map((f) => {
                        const vlOptions = f.valueList ? valueListOptionsByField[f.name] ?? [] : null;
                        return (
                          <label
                            key={f.name}
                            style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}
                          >
                            <span style={{ color: 'var(--ide-muted)', fontWeight: 600 }}>
                              {f.label} {f.isKey ? '(key)' : ''}
                            </span>
                            {vlOptions ? (
                              <select
                                disabled={f.isKey}
                                value={editDraft[f.name] ?? ''}
                                onChange={(e) =>
                                  setEditDraft((prev) => ({ ...prev, [f.name]: e.target.value }))
                                }
                                className="ide-http-input"
                                style={{ minWidth: 0, opacity: f.isKey ? 0.65 : 1 }}
                                data-valuelist="true"
                                data-testid={`fiori-edit-field-${f.name}`}
                              >
                                <option value="">— Select {f.label} —</option>
                                {vlOptions.map((opt) => (
                                  <option key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <input
                                type="text"
                                disabled={f.isKey}
                                value={editDraft[f.name] ?? ''}
                                onChange={(e) =>
                                  setEditDraft((prev) => ({ ...prev, [f.name]: e.target.value }))
                                }
                                className="ide-http-input"
                                style={{ minWidth: 0, opacity: f.isKey ? 0.65 : 1 }}
                                data-testid={`fiori-edit-field-${f.name}`}
                              />
                            )}
                          </label>
                        );
                      })}
                    </div>
                    <div style={{ marginTop: 12, display: 'flex', gap: 8 }}>
                      <Button
                        design="Emphasized"
                        type="Submit"
                        disabled={loading}
                        data-testid="fiori-save-edit-btn"
                      >
                        Save Changes
                      </Button>
                      <Button design="Transparent" onClick={() => setEditingObjectPage(false)}>
                        Cancel
                      </Button>
                    </div>
                  </form>
                ) : (
                  objectPageFacets.map((facet, idx) => (
                    <div key={`${facet.label}-${idx}`} className="ide-section-card">
                      <div className="ide-section-title">
                        <span>{facet.label}</span>
                      </div>
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))',
                          gap: 10,
                        }}
                      >
                        {facet.fields.map((col) => (
                          <div
                            key={col.field}
                            style={{
                              padding: '6px 8px',
                              borderRadius: 5,
                              background: 'var(--ide-surface)',
                              border: '1px solid var(--ide-border)',
                            }}
                          >
                            <div style={{ fontSize: 11, color: 'var(--ide-muted)', fontWeight: 600 }}>
                              {col.label}
                            </div>
                            <div
                              style={{
                                marginTop: 2,
                                fontSize: 12.5,
                                fontFamily: 'var(--ide-mono)',
                                wordBreak: 'break-word',
                              }}
                            >
                              {selectedRow[col.field] === undefined || selectedRow[col.field] === null
                                ? '—'
                                : String(selectedRow[col.field])}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))
                )}
              </div>
            ) : (
              /* ─── SAP Fiori Elements List Report ─── */
              <div data-testid="fiori-list-report">
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    marginBottom: 10,
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <h3 style={{ margin: 0, fontSize: 16 }}>
                      {entityMeta.headerInfo.typeNamePlural}
                    </h3>
                    <Tag design="Information" hideStateIcon>
                      {filteredAndSortedRows.length} / {rows.length} items
                    </Tag>
                    {entityMeta.readOnly && (
                      <Tag design="Neutral" hideStateIcon data-testid="fiori-readonly-badge">
                        Read-Only Entity
                      </Tag>
                    )}
                  </div>
                  <Button
                    design="Emphasized"
                    disabled={entityMeta.readOnly || loading}
                    data-testid="fiori-create-btn"
                    onClick={handleOpenCreate}
                  >
                    + Create
                  </Button>
                </div>

                {/* Create Record Dialog Panel (POST) */}
                {createOpen && !entityMeta.readOnly && (
                  <form
                    onSubmit={(e) => void handleCreateSubmit(e)}
                    className="ide-section-card"
                    data-testid="fiori-create-dialog"
                    style={{ borderColor: 'var(--ide-brand)' }}
                  >
                    <div className="ide-section-title">
                      <span>New {entityMeta.headerInfo.typeName} (POST {entityMeta.entityPath})</span>
                    </div>
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))',
                        gap: 8,
                      }}
                    >
                      {effectiveFieldsForForm.map((f) => {
                        const vlOptions = f.valueList ? valueListOptionsByField[f.name] ?? [] : null;
                        return (
                          <label
                            key={f.name}
                            style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11.5 }}
                          >
                            <span style={{ color: 'var(--ide-muted)', fontWeight: 600 }}>
                              {f.label} ({f.type})
                            </span>
                            {vlOptions ? (
                              <select
                                value={createDraft[f.name] ?? ''}
                                onChange={(e) =>
                                  setCreateDraft((prev) => ({ ...prev, [f.name]: e.target.value }))
                                }
                                className="ide-http-input"
                                style={{ minWidth: 0 }}
                                data-valuelist="true"
                                data-testid={`fiori-create-field-${f.name}`}
                              >
                                <option value="">— Select {f.label} —</option>
                                {vlOptions.map((opt) => (
                                  <option key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <input
                                type="text"
                                value={createDraft[f.name] ?? ''}
                                onChange={(e) =>
                                  setCreateDraft((prev) => ({ ...prev, [f.name]: e.target.value }))
                                }
                                placeholder={f.name}
                                className="ide-http-input"
                                style={{ minWidth: 0 }}
                                data-testid={`fiori-create-field-${f.name}`}
                              />
                            )}
                          </label>
                        );
                      })}
                    </div>
                    <div style={{ marginTop: 10, display: 'flex', gap: 8 }}>
                      <Button
                        design="Emphasized"
                        type="Submit"
                        disabled={loading}
                        data-testid="fiori-create-submit-btn"
                      >
                        Create Record
                      </Button>
                      <Button design="Transparent" onClick={() => setCreateOpen(false)}>
                        Cancel
                      </Button>
                    </div>
                  </form>
                )}

                {/* Inline Pure-SVG Analytics Chart (@UI.Chart) */}
                {entityMeta.chart && filteredAndSortedRows.length > 0 && (
                  <FioriUiChartCard chart={entityMeta.chart} rows={filteredAndSortedRows} />
                )}

                {/* Selection / Filter Bar (@UI.SelectionFields + @Common.ValueList) */}
                <div className="ide-http-bar" style={{ marginBottom: 10 }}>
                  <input
                    type="search"
                    aria-label="Search List Report"
                    data-testid="fiori-search-input"
                    className="ide-http-input"
                    placeholder={`Search ${entityMeta.headerInfo.typeNamePlural}…`}
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                  />
                  {effectiveSelectionFields.map((field) => {
                    const fieldMeta = effectiveFieldsForForm.find((f) => f.name === field);
                    const vlOptions = fieldMeta?.valueList
                      ? valueListOptionsByField[field] ?? []
                      : null;
                    if (vlOptions) {
                      return (
                        <select
                          key={field}
                          aria-label={`Filter by ${fieldMeta?.label ?? humanizeField(field)}`}
                          data-testid={`fiori-valuelist-filter-${field}`}
                          className="ide-http-input"
                          style={{ maxWidth: 185, minWidth: 120 }}
                          value={fieldFilters[field] ?? ''}
                          onChange={(e) =>
                            setFieldFilters((prev) => ({ ...prev, [field]: e.target.value }))
                          }
                        >
                          <option value="">All {fieldMeta?.label ?? humanizeField(field)}</option>
                          {vlOptions.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      );
                    }
                    return (
                      <input
                        key={field}
                        type="text"
                        aria-label={`Filter by ${humanizeField(field)}`}
                        className="ide-http-input"
                        style={{ maxWidth: 165, minWidth: 110 }}
                        placeholder={`${humanizeField(field)}…`}
                        value={fieldFilters[field] ?? ''}
                        onChange={(e) =>
                          setFieldFilters((prev) => ({ ...prev, [field]: e.target.value }))
                        }
                      />
                    );
                  })}
                  {(searchQuery || Object.values(fieldFilters).some(Boolean)) && (
                    <Button
                      design="Transparent"
                      onClick={() => {
                        setSearchQuery('');
                        setFieldFilters({});
                      }}
                    >
                      Clear Filters
                    </Button>
                  )}
                </div>

                {/* Sortable @UI.LineItem Data Table */}
                <div className="ide-table-wrap" style={{ marginTop: 0 }}>
                  <table className="ide-table" data-testid="fiori-list-table">
                    <thead>
                      <tr>
                        {effectiveColumns.map((col) => {
                          const isSorted = sortState?.field === col.field;
                          return (
                            <th
                              key={col.field}
                              onClick={() => toggleSort(col.field)}
                              style={{ cursor: 'pointer', userSelect: 'none' }}
                              title={`Sort by ${col.label}`}
                              data-testid={`fiori-sort-${col.field}`}
                            >
                              {col.label}{' '}
                              {isSorted ? (sortState.dir === 'asc' ? '▲' : '▼') : ''}
                            </th>
                          );
                        })}
                        <th style={{ textAlign: 'right' }}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredAndSortedRows.length === 0 ? (
                        <tr>
                          <td
                            colSpan={effectiveColumns.length + 1}
                            style={{
                              textAlign: 'center',
                              padding: 18,
                              color: 'var(--ide-muted)',
                            }}
                          >
                            {loading ? 'Loading OData V4 records…' : 'No matching records found.'}
                          </td>
                        </tr>
                      ) : (
                        filteredAndSortedRows.map((row, idx) => (
                          <tr
                            key={idx}
                            data-testid={`fiori-row-${idx}`}
                            onClick={() => openObjectPage(row, false)}
                            style={{ cursor: 'pointer' }}
                          >
                            {effectiveColumns.map((col) => (
                              <td key={col.field}>
                                {row[col.field] === null || row[col.field] === undefined
                                  ? ''
                                  : typeof row[col.field] === 'object'
                                  ? JSON.stringify(row[col.field])
                                  : String(row[col.field])}
                              </td>
                            ))}
                            <td
                              style={{ textAlign: 'right', whiteSpace: 'nowrap' }}
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                className="ide-chip"
                                disabled={entityMeta.readOnly}
                                title={entityMeta.readOnly ? 'Read-Only Entity' : 'Edit'}
                                data-testid={`fiori-row-edit-${idx}`}
                                style={{
                                  marginRight: 4,
                                  opacity: entityMeta.readOnly ? 0.45 : 1,
                                  cursor: entityMeta.readOnly ? 'not-allowed' : 'pointer',
                                }}
                                onClick={() => openObjectPage(row, true)}
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                className="ide-chip"
                                disabled={entityMeta.readOnly}
                                title={entityMeta.readOnly ? 'Read-Only Entity' : 'Delete'}
                                data-testid={`fiori-row-delete-${idx}`}
                                style={{
                                  opacity: entityMeta.readOnly ? 0.45 : 1,
                                  cursor: entityMeta.readOnly ? 'not-allowed' : 'pointer',
                                }}
                                onClick={() => void handleDeleteRow(row)}
                              >
                                Delete
                              </button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        ) : (
          /* ─── Mode 2: Sandboxed SAPUI5 <iframe> Runner ─── */
          <div
            style={{ display: 'flex', flexDirection: 'column', height: '100%' }}
            data-testid="sapui5-iframe-pane"
          >
            <div
              style={{
                padding: '6px 12px',
                fontSize: 11.5,
                background: 'var(--ide-surface-subtle)',
                borderBottom: '1px solid var(--ide-border)',
                color: 'var(--ide-muted)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <span>
                {webappFiles.length > 0
                  ? `Running workspace webapp/ (${webappFiles.map((f) => f.name).join(', ')}) bridged to in-browser CAP OData V4`
                  : `Auto-generated SAPUI5 XML View for ${entityMeta.entityPath} · postMessage OData V4 bridge active`}
              </span>
              <Tag design="Information" hideStateIcon>
                sandbox=&quot;allow-scripts&quot;
              </Tag>
            </div>
            <iframe
              key={iframeKey}
              ref={iframeRef}
              title="Sandboxed SAPUI5 Live Preview"
              sandbox="allow-scripts"
              srcDoc={iframeSrcDoc}
              data-testid="sapui5-sandbox-iframe"
              style={{
                flex: 1,
                width: '100%',
                minHeight: 260,
                border: 'none',
                background: '#ffffff',
              }}
            />
          </div>
        )}
      </div>

      {/* Bottom Live OData Request Log Strip */}
      <div
        data-testid="ui5-odata-log-strip"
        style={{
          borderTop: '1px solid var(--ide-border)',
          background: 'var(--ide-surface-subtle)',
          padding: '6px 10px',
          maxHeight: 116,
          overflowY: 'auto',
          fontSize: 11,
          fontFamily: 'var(--ide-mono)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: requestLogs.length > 0 ? 4 : 0,
            color: 'var(--ide-muted)',
            fontWeight: 700,
          }}
        >
          <span>LIVE ODATA V4 REQUEST LOG ({requestLogs.length})</span>
          {requestLogs.length > 0 && (
            <button
              type="button"
              onClick={() => setRequestLogs([])}
              style={{
                border: 'none',
                background: 'transparent',
                color: 'var(--ide-muted)',
                cursor: 'pointer',
                fontSize: 11,
              }}
            >
              Clear
            </button>
          )}
        </div>
        {requestLogs.length === 0 ? (
          <div style={{ color: 'var(--ide-muted)' }}>No OData V4 requests recorded yet.</div>
        ) : (
          requestLogs.map((entry) => (
            <div
              key={entry.id}
              data-testid="ui5-odata-log-entry"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '2px 0',
                flexWrap: 'wrap',
              }}
            >
              <span style={{ color: 'var(--ide-muted)' }}>{entry.time}</span>
              <Tag design="Information" hideStateIcon>
                {entry.method}
              </Tag>
              <span style={{ flex: 1, minWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {entry.path}
              </span>
              <Tag design={statusTagDesign(entry.status)} hideStateIcon>
                {entry.status}
              </Tag>
              <span style={{ color: 'var(--ide-muted)' }}>{entry.durationMs}ms</span>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
