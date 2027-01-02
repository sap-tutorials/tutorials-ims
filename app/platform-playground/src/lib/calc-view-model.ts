/**
 * Pure-TypeScript SAP HANA Cloud `.hdbcalculationview` XML parser, graph model,
 * workspace DataSource discoverer, and serializer.
 *
 * Compatible with both `hana-cli` (SAP HANA HDI Calculation View Editor) and
 * `sap-cap-playground`'s native `hdb_artifacts.rs` runtime evaluator.
 */

export type CalcViewDataCategory = 'DIMENSION' | 'CUBE' | 'DEFAULT';
export type CalcViewDimensionType = 'STANDARD' | 'TIME' | 'GEOGRAPHY';
export type CalcViewNodeType = 'join' | 'projection' | 'aggregation' | 'union';
export type CalcViewJoinType = 'inner' | 'leftOuter' | 'rightOuter' | 'fullOuter';
export type CalcViewCardinality = '1..1' | '1..N' | 'N..1' | 'N..M';
export type CalcViewAggregationType = 'sum' | 'min' | 'max' | 'count' | 'avg';
export type CalcViewDataSourceType = 'table' | 'view' | 'calculationView';

export interface CalcViewDataSourceColumn {
  name: string;
  dataType?: string;
  isKey?: boolean;
  isNumeric?: boolean;
}

export interface CalcViewDataSource {
  id: string;
  resourceUri: string;
  type: CalcViewDataSourceType;
  columns: CalcViewDataSourceColumn[];
}

export interface CalcViewColumnMapping {
  type: 'attribute' | 'constant';
  source: string;
  target: string;
  constantValue?: string;
  isNull?: boolean;
}

export interface CalcViewNodeInput {
  node: string;
  mappings: CalcViewColumnMapping[];
}

export interface CalcViewOutputColumn {
  id: string;
  sourceColumn?: string;
  sourceNode?: string;
  dataType?: string;
  aggregationType?: CalcViewAggregationType;
  hidden?: boolean;
  label?: string;
}

export interface CalcViewJoinCondition {
  leftColumn: string;
  rightColumn: string;
  operator?: '=';
}

export interface CalcViewJoinConfig {
  joinType: CalcViewJoinType;
  cardinality: CalcViewCardinality;
  conditions: CalcViewJoinCondition[];
}

export interface CalcViewNode {
  id: string;
  type: CalcViewNodeType;
  description?: string;
  inputs: CalcViewNodeInput[];
  outputColumns: CalcViewOutputColumn[];
  filterExpression?: string;
  joinConfig?: CalcViewJoinConfig;
}

export interface CalcViewSemanticAttribute {
  id: string;
  sourceColumn: string;
  isKey?: boolean;
  label?: string;
  order?: number;
}

export interface CalcViewSemanticMeasure {
  id: string;
  sourceColumn: string;
  aggregationType: CalcViewAggregationType;
  label?: string;
  order?: number;
}

export interface CalcViewLogicalModel {
  attributes: CalcViewSemanticAttribute[];
  measures: CalcViewSemanticMeasure[];
}

export interface CalcViewModel {
  id: string;
  description: string;
  dataCategory: CalcViewDataCategory;
  dimensionType?: CalcViewDimensionType;
  applyPrivilegeType: string;
  schemaVersion: string;
  dataSources: CalcViewDataSource[];
  calculationViews: CalcViewNode[];
  logicalModel: CalcViewLogicalModel;
  outputNodeId: string;
  parseError?: string;
}

export interface DiscoveredDataSource {
  id: string;
  resourceUri: string;
  sourceFiles: string[];
  columns: CalcViewDataSourceColumn[];
}

export const SEMANTICS_NODE_ID = '__SEMANTICS__';

/* ─── Pure-TS Lightweight XML Parser ──────────────────────────────────────── */

interface XmlElement {
  name: string;
  localName: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  text: string;
}

function unescapeXml(raw: string): string {
  return raw.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (_m, ent: string) => {
    switch (ent) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default: {
        if (ent.startsWith('#x') || ent.startsWith('#X')) {
          const code = Number.parseInt(ent.slice(2), 16);
          return Number.isFinite(code) ? String.fromCodePoint(code) : '';
        }
        if (ent.startsWith('#')) {
          const code = Number.parseInt(ent.slice(1), 10);
          return Number.isFinite(code) ? String.fromCodePoint(code) : '';
        }
        return '';
      }
    }
  });
}

function escapeXmlAttr(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeXmlText(raw: string): string {
  return raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function localNameOf(tagName: string): string {
  const idx = tagName.indexOf(':');
  return idx >= 0 ? tagName.slice(idx + 1) : tagName;
}

function parseAttributes(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(attrText)) !== null) {
    const val = m[2] !== undefined ? m[2] : (m[3] ?? '');
    attrs[m[1]] = unescapeXml(val);
  }
  return attrs;
}

function parseXmlDocument(xml: string): XmlElement | null {
  const stack: XmlElement[] = [];
  let root: XmlElement | null = null;
  const len = xml.length;
  let pos = 0;

  while (pos < len) {
    const lt = xml.indexOf('<', pos);
    if (lt < 0) {
      if (stack.length > 0) {
        stack[stack.length - 1].text += unescapeXml(xml.slice(pos));
      }
      break;
    }

    if (lt > pos && stack.length > 0) {
      stack[stack.length - 1].text += unescapeXml(xml.slice(pos, lt));
    }

    // Comments <!-- ... -->
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      pos = end >= 0 ? end + 3 : len;
      continue;
    }

    // CDATA <![CDATA[ ... ]]>
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      const cdata = end >= 0 ? xml.slice(lt + 9, end) : xml.slice(lt + 9);
      if (stack.length > 0) {
        stack[stack.length - 1].text += cdata;
      }
      pos = end >= 0 ? end + 3 : len;
      continue;
    }

    // Processing instruction <?xml ... ?> or <!DOCTYPE ...>
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      pos = end >= 0 ? end + 2 : len;
      continue;
    }
    if (xml.startsWith('<!', lt)) {
      const end = xml.indexOf('>', lt + 2);
      pos = end >= 0 ? end + 1 : len;
      continue;
    }

    // Find closing '>' outside quotes
    let gt = lt + 1;
    let quote: '"' | "'" | null = null;
    while (gt < len) {
      const ch = xml[gt];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      gt++;
    }
    if (gt >= len) break;

    const rawTag = xml.slice(lt + 1, gt).trim();
    pos = gt + 1;
    if (!rawTag) continue;

    // Closing tag </name>
    if (rawTag.startsWith('/')) {
      const closeName = rawTag.slice(1).trim();
      const closeLocal = localNameOf(closeName).toLowerCase();
      for (let i = stack.length - 1; i >= 0; i--) {
        if (
          stack[i].name === closeName ||
          stack[i].localName.toLowerCase() === closeLocal
        ) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const selfClosing = rawTag.endsWith('/');
    const inner = selfClosing ? rawTag.slice(0, -1).trim() : rawTag;
    const spaceIdx = inner.search(/\s/);
    const tagName = spaceIdx >= 0 ? inner.slice(0, spaceIdx) : inner;
    const attrPart = spaceIdx >= 0 ? inner.slice(spaceIdx + 1) : '';
    if (!tagName) continue;

    const elem: XmlElement = {
      name: tagName,
      localName: localNameOf(tagName),
      attrs: parseAttributes(attrPart),
      children: [],
      text: '',
    };

    if (stack.length > 0) {
      stack[stack.length - 1].children.push(elem);
    } else if (!root) {
      root = elem;
    }

    if (!selfClosing) {
      stack.push(elem);
    }
  }

  return root;
}

function findChild(el: XmlElement | undefined, localName: string): XmlElement | undefined {
  if (!el) return undefined;
  const low = localName.toLowerCase();
  return el.children.find((c) => c.localName.toLowerCase() === low);
}

function findChildren(el: XmlElement | undefined, localName: string): XmlElement[] {
  if (!el) return [];
  const low = localName.toLowerCase();
  return el.children.filter((c) => c.localName.toLowerCase() === low);
}

function stripHash(ref: string | undefined): string {
  if (!ref) return '';
  return ref.trim().replace(/^#/, '');
}

function cleanResourceUri(uri: string): string {
  const trimmed = uri.trim();
  const slashPart = trimmed.includes('/') ? trimmed.slice(trimmed.lastIndexOf('/') + 1) : trimmed;
  return slashPart.replace(/^["`[]+|["`\]]+$/g, '');
}

export function fileStemFromName(fileName: string): string {
  const base = fileName.split('/').pop() ?? fileName;
  const stem = base.replace(/\.hdbcalculationview$/i, '').replace(/\.[^.]+$/, '');
  return stem.replace(/[^A-Za-z0-9_]/g, '_') || 'CALC_VIEW';
}

/* ─── Cardinality & Join Type Helpers ─────────────────────────────────────── */

export function parseCardinality(raw?: string): CalcViewCardinality {
  switch ((raw ?? '').trim().toUpperCase()) {
    case 'C1_1':
    case '1..1':
      return '1..1';
    case 'C1_N':
    case '1..N':
      return '1..N';
    case 'CN_1':
    case 'N..1':
      return 'N..1';
    case 'CN_N':
    case 'CN_M':
    case 'N..M':
    case 'N..N':
      return 'N..M';
    default:
      return '1..N';
  }
}

export function serializeCardinality(card: CalcViewCardinality): string {
  switch (card) {
    case '1..1':
      return 'C1_1';
    case '1..N':
      return 'C1_N';
    case 'N..1':
      return 'CN_1';
    case 'N..M':
      return 'CN_N';
  }
}

function normalizeJoinType(raw?: string): CalcViewJoinType {
  const low = (raw ?? 'inner').trim().toLowerCase();
  if (low === 'leftouter' || low === 'left') return 'leftOuter';
  if (low === 'rightouter' || low === 'right') return 'rightOuter';
  if (low === 'fullouter' || low === 'full') return 'fullOuter';
  return 'inner';
}

function normalizeAggType(raw?: string): CalcViewAggregationType | undefined {
  const low = (raw ?? '').trim().toLowerCase();
  if (low === 'sum' || low === 'min' || low === 'max' || low === 'count' || low === 'avg') {
    return low;
  }
  return undefined;
}

function inferNodeType(xsiType: string): CalcViewNodeType {
  const low = xsiType.toLowerCase();
  if (low.includes('joinview')) return 'join';
  if (low.includes('aggregationview')) return 'aggregation';
  if (low.includes('unionview')) return 'union';
  return 'projection';
}

function getXsiType(nodeType: CalcViewNodeType): string {
  switch (nodeType) {
    case 'join':
      return 'Calculation:JoinView';
    case 'aggregation':
      return 'Calculation:AggregationView';
    case 'union':
      return 'Calculation:UnionView';
    case 'projection':
      return 'Calculation:ProjectionView';
  }
}

/* ─── Parser: XML -> CalcViewModel ────────────────────────────────────────── */

export function createDefaultCalcViewModel(id = 'V_CALC_VIEW'): CalcViewModel {
  return {
    id,
    description: id,
    dataCategory: 'CUBE',
    applyPrivilegeType: 'NONE',
    schemaVersion: '3.0',
    dataSources: [],
    calculationViews: [],
    logicalModel: {
      attributes: [],
      measures: [],
    },
    outputNodeId: '',
  };
}

export function parseCalcViewXml(xml: string, fallbackFileName = 'CALC_VIEW.hdbcalculationview'): CalcViewModel {
  const defaultId = fileStemFromName(fallbackFileName);
  const trimmed = xml.trim();
  if (!trimmed) {
    return createDefaultCalcViewModel(defaultId);
  }

  const root = parseXmlDocument(trimmed);
  if (!root || !root.localName.toLowerCase().includes('scenario')) {
    return {
      ...createDefaultCalcViewModel(defaultId),
      parseError: 'Missing <Calculation:scenario> root element — initialized a fresh graphical model.',
    };
  }

  const id = root.attrs.id?.trim() || defaultId;
  const descEl = findChild(root, 'descriptions');
  const description = descEl?.attrs.defaultDescription ?? '';

  const rawCategory = (root.attrs.dataCategory ?? 'CUBE').toUpperCase();
  const dataCategory: CalcViewDataCategory =
    rawCategory === 'DIMENSION' || rawCategory === 'CUBE' || rawCategory === 'DEFAULT'
      ? rawCategory
      : 'CUBE';

  const rawDimType = (root.attrs.dimensionType ?? '').toUpperCase();
  const dimensionType: CalcViewDimensionType | undefined =
    rawDimType === 'STANDARD' || rawDimType === 'TIME' || rawDimType === 'GEOGRAPHY'
      ? rawDimType
      : dataCategory === 'DIMENSION'
      ? 'STANDARD'
      : undefined;

  const applyPrivilegeType = root.attrs.applyPrivilegeType || 'NONE';
  const schemaVersion = root.attrs.schemaVersion || '3.0';

  // 1. Parse <dataSources>
  const dsContainer = findChild(root, 'dataSources');
  const dataSources: CalcViewDataSource[] = findChildren(dsContainer, 'DataSource').map((dsEl) => {
    const dsId = stripHash(dsEl.attrs.id);
    const resUriEl = findChild(dsEl, 'resourceUri');
    const resourceUri = cleanResourceUri(resUriEl?.text.trim() || dsId);
    const rawType = (dsEl.attrs.type ?? '').toUpperCase();
    const type: CalcViewDataSourceType =
      rawType.includes('CALCULATION')
        ? 'calculationView'
        : rawType.includes('VIEW')
        ? 'view'
        : 'table';
    return {
      id: dsId || resourceUri,
      resourceUri: resourceUri || dsId,
      type,
      columns: [],
    };
  });

  // 2. Parse <calculationViews>
  const cvContainer = findChild(root, 'calculationViews');
  const calculationViews: CalcViewNode[] = findChildren(cvContainer, 'calculationView').map((cvEl) => {
    const nodeId = stripHash(cvEl.attrs.id) || 'Node_1';
    const xsiType = cvEl.attrs['xsi:type'] || cvEl.attrs.type || 'Calculation:ProjectionView';
    const type = inferNodeType(xsiType);
    const nodeDesc = findChild(cvEl, 'descriptions')?.attrs.defaultDescription;

    // Inputs & mappings
    const rawInputs: CalcViewNodeInput[] = findChildren(cvEl, 'input').map((inpEl) => {
      const targetNode = stripHash(inpEl.attrs.node);
      const mappings: CalcViewColumnMapping[] = findChildren(inpEl, 'mapping').map((mEl) => {
        const mType = (mEl.attrs['xsi:type'] ?? '').toLowerCase();
        if (mType.includes('constant')) {
          return {
            type: 'constant',
            source: '',
            target: mEl.attrs.target ?? '',
            constantValue: mEl.attrs.value ?? '',
            isNull: mEl.attrs.null === 'true',
          };
        }
        const target = mEl.attrs.target ?? '';
        const source = mEl.attrs.source ?? target;
        return {
          type: 'attribute',
          source,
          target,
        };
      });
      return { node: targetNode, mappings };
    });

    // ViewAttributes
    const vaContainer = findChild(cvEl, 'viewAttributes');
    const hiddenJoinAttrIds = new Set<string>();
    const rawViewAttrs = findChildren(vaContainer, 'viewAttribute');
    for (const va of rawViewAttrs) {
      const vaId = va.attrs.id ?? '';
      if (va.attrs.hidden === 'true' && vaId.startsWith('JOIN$')) {
        hiddenJoinAttrIds.add(vaId);
      }
    }

    // JoinConfig
    let joinConfig: CalcViewJoinConfig | undefined;
    if (type === 'join') {
      const joinType = normalizeJoinType(cvEl.attrs.joinType);
      const cardinality = parseCardinality(cvEl.attrs.cardinality);
      const leftMappings = rawInputs[0]?.mappings ?? [];
      const rightMappings = rawInputs[1]?.mappings ?? [];
      const conditions: CalcViewJoinCondition[] = [];

      for (const jaEl of findChildren(cvEl, 'joinAttribute')) {
        const attrName = jaEl.attrs.name?.trim() ?? '';
        if (!attrName) continue;
        const leftMap = leftMappings.find((m) => m.type === 'attribute' && m.target === attrName);
        const rightMap = rightMappings.find((m) => m.type === 'attribute' && m.target === attrName);

        let leftColumn = leftMap?.source || attrName;
        let rightColumn = rightMap?.source || attrName;
        if (!leftMap && !rightMap && attrName.startsWith('JOIN$')) {
          const parts = attrName.slice(5).split('$');
          if (parts.length >= 2) {
            leftColumn = parts[0];
            rightColumn = parts.slice(1).join('$');
          }
          hiddenJoinAttrIds.add(attrName);
        }
        conditions.push({ leftColumn, rightColumn, operator: '=' });
      }

      joinConfig = { joinType, cardinality, conditions };
    }

    // Clean synthetic hidden JOIN$ mappings out of inputs so UI sees real user mappings
    const inputs: CalcViewNodeInput[] = rawInputs.map((inp) => ({
      node: inp.node,
      mappings: inp.mappings.filter((m) => !hiddenJoinAttrIds.has(m.target)),
    }));

    // Build source lookup for outputColumns
    const sourceLookup = new Map<string, { source: string; sourceNode: string }>();
    for (const inp of inputs) {
      for (const m of inp.mappings) {
        if (m.type === 'attribute' && m.target && !sourceLookup.has(m.target)) {
          sourceLookup.set(m.target, { source: m.source, sourceNode: inp.node });
        }
      }
    }

    let outputColumns: CalcViewOutputColumn[] = rawViewAttrs
      .filter((va) => {
        const vaId = va.attrs.id ?? '';
        return vaId.length > 0 && !hiddenJoinAttrIds.has(vaId);
      })
      .map((va) => {
        const vaId = va.attrs.id;
        const mapped = sourceLookup.get(vaId);
        const label = findChild(va, 'descriptions')?.attrs.defaultDescription;
        return {
          id: vaId,
          sourceColumn: mapped ? mapped.source : vaId,
          sourceNode: mapped?.sourceNode,
          dataType: va.attrs.datatype || undefined,
          aggregationType: normalizeAggType(va.attrs.aggregationType),
          hidden: va.attrs.hidden === 'true' ? true : undefined,
          label: label && label !== vaId ? label : undefined,
        };
      });

    // If XML omitted <viewAttributes>, derive output columns from <input><mapping>
    if (outputColumns.length === 0) {
      const seen = new Set<string>();
      for (const inp of inputs) {
        for (const m of inp.mappings) {
          if (m.target && !seen.has(m.target)) {
            seen.add(m.target);
            outputColumns.push({
              id: m.target,
              sourceColumn: m.type === 'attribute' ? m.source : m.target,
              sourceNode: inp.node,
            });
          }
        }
      }
    }

    const filterEl = findChild(cvEl, 'filter');
    const filterFormula = findChild(filterEl, 'formula')?.text.trim();
    const filterExpression = (filterFormula || filterEl?.text.trim() || '') || undefined;

    return {
      id: nodeId,
      type,
      description: nodeDesc || undefined,
      inputs,
      outputColumns,
      filterExpression,
      joinConfig,
    };
  });

  // 3. Parse <logicalModel>
  const lmEl = findChild(root, 'logicalModel');
  const explicitOutputNodeId = stripHash(lmEl?.attrs.id);
  const attributes: CalcViewSemanticAttribute[] = [];
  const measures: CalcViewSemanticMeasure[] = [];

  const attrsEl = findChild(lmEl, 'attributes');
  for (const attrEl of findChildren(attrsEl, 'attribute')) {
    const attrId = attrEl.attrs.id?.trim();
    if (!attrId) continue;
    const keyMapEl = findChild(attrEl, 'keyMapping');
    const sourceColumn =
      keyMapEl?.attrs.columnName ||
      attrEl.attrs.columnName ||
      attrEl.attrs.source ||
      attrId;
    const label = findChild(attrEl, 'descriptions')?.attrs.defaultDescription;
    const orderNum = attrEl.attrs.order ? Number.parseInt(attrEl.attrs.order, 10) : undefined;
    attributes.push({
      id: attrId,
      sourceColumn,
      isKey: attrEl.attrs.key === 'true' || attrEl.attrs.isKey === 'true',
      label: label && label !== attrId ? label : undefined,
      order: Number.isFinite(orderNum) ? orderNum : undefined,
    });
  }

  // Support both <baseMeasures> (HANA Studio / hana-cli) and <measures>
  const measureContainers = [
    ...findChildren(lmEl, 'baseMeasures'),
    ...findChildren(lmEl, 'measures'),
  ];
  const seenMeasures = new Set<string>();
  for (const mc of measureContainers) {
    for (const mEl of findChildren(mc, 'measure')) {
      const mId = mEl.attrs.id?.trim();
      if (!mId || seenMeasures.has(mId)) continue;
      seenMeasures.add(mId);
      const mapEl = findChild(mEl, 'measureMapping');
      const sourceColumn =
        mapEl?.attrs.columnName || mEl.attrs.columnName || mEl.attrs.source || mId;
      const label = findChild(mEl, 'descriptions')?.attrs.defaultDescription;
      const orderNum = mEl.attrs.order ? Number.parseInt(mEl.attrs.order, 10) : undefined;
      measures.push({
        id: mId,
        sourceColumn,
        aggregationType: normalizeAggType(mEl.attrs.aggregationType) ?? 'sum',
        label: label && label !== mId ? label : undefined,
        order: Number.isFinite(orderNum) ? orderNum : undefined,
      });
    }
  }

  // Infer offline columns for DataSources from existing input mappings
  const dsMap = new Map(dataSources.map((d) => [d.id, d]));
  for (const cv of calculationViews) {
    for (const inp of cv.inputs) {
      const ds = dsMap.get(inp.node);
      if (!ds) continue;
      const existing = new Set(ds.columns.map((c) => c.name.toUpperCase()));
      for (const m of inp.mappings) {
        if (m.type === 'attribute' && m.source && !existing.has(m.source.toUpperCase())) {
          existing.add(m.source.toUpperCase());
          ds.columns.push({ name: m.source });
        }
      }
      if (cv.type === 'join' && cv.joinConfig) {
        const isLeft = cv.inputs[0]?.node === ds.id;
        const isRight = cv.inputs[1]?.node === ds.id;
        for (const cond of cv.joinConfig.conditions) {
          if (isLeft && cond.leftColumn && !existing.has(cond.leftColumn.toUpperCase())) {
            existing.add(cond.leftColumn.toUpperCase());
            ds.columns.push({ name: cond.leftColumn });
          }
          if (isRight && cond.rightColumn && !existing.has(cond.rightColumn.toUpperCase())) {
            existing.add(cond.rightColumn.toUpperCase());
            ds.columns.push({ name: cond.rightColumn });
          }
        }
      }
    }
  }

  const outputNodeId = resolveRootOutputNodeId({
    outputNodeId: explicitOutputNodeId,
    calculationViews,
    dataSources,
  });

  return {
    id,
    description,
    dataCategory,
    dimensionType,
    applyPrivilegeType,
    schemaVersion,
    dataSources,
    calculationViews,
    logicalModel: { attributes, measures },
    outputNodeId,
  };
}

export function resolveRootOutputNodeId(model: {
  outputNodeId?: string;
  calculationViews: CalcViewNode[];
  dataSources: CalcViewDataSource[];
}): string {
  if (model.outputNodeId) {
    const exists =
      model.calculationViews.some((n) => n.id === model.outputNodeId) ||
      model.dataSources.some((d) => d.id === model.outputNodeId);
    if (exists) return model.outputNodeId;
  }
  if (model.calculationViews.length > 0) {
    const consumed = new Set<string>();
    for (const cv of model.calculationViews) {
      for (const inp of cv.inputs) {
        consumed.add(inp.node);
      }
    }
    const topNodes = model.calculationViews.filter((n) => !consumed.has(n.id));
    if (topNodes.length > 0) return topNodes[topNodes.length - 1].id;
    return model.calculationViews[model.calculationViews.length - 1].id;
  }
  if (model.dataSources.length > 0) {
    return model.dataSources[0].id;
  }
  return '';
}

/* ─── Serializer: CalcViewModel -> SAP HANA Cloud XML ─────────────────────── */

export function serializeCalcViewXml(model: CalcViewModel): string {
  const rootNodeId = resolveRootOutputNodeId(model);
  const lines: string[] = [];

  lines.push('<?xml version="1.0" encoding="UTF-8"?>');

  const scenarioAttrs: string[] = [
    'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"',
    'xmlns:Calculation="http://www.sap.com/ndb/BiModelCalculation.ecore"',
    `id="${escapeXmlAttr(model.id || 'CALC_VIEW')}"`,
    `applyPrivilegeType="${escapeXmlAttr(model.applyPrivilegeType || 'NONE')}"`,
    `dataCategory="${escapeXmlAttr(model.dataCategory || 'CUBE')}"`,
    `schemaVersion="${escapeXmlAttr(model.schemaVersion || '3.0')}"`,
  ];
  if (model.dataCategory === 'DIMENSION' && model.dimensionType) {
    scenarioAttrs.push(`dimensionType="${escapeXmlAttr(model.dimensionType)}"`);
  }
  const outputViewType = model.dataCategory === 'DIMENSION' ? 'Projection' : 'Aggregation';
  scenarioAttrs.push(`outputViewType="${outputViewType}"`);

  lines.push(`<Calculation:scenario ${scenarioAttrs.join(' ')}>`);
  lines.push(
    `  <descriptions defaultDescription="${escapeXmlAttr(model.description || model.id)}"/>`
  );
  lines.push('  <localVariables/>');
  lines.push('  <variableMappings/>');

  // <dataSources>
  if (model.dataSources.length === 0) {
    lines.push('  <dataSources/>');
  } else {
    lines.push('  <dataSources>');
    for (const ds of model.dataSources) {
      const dsAttrs: string[] = [`id="${escapeXmlAttr(ds.id)}"`];
      if (ds.type === 'calculationView') dsAttrs.push('type="CALCULATION_VIEW"');
      else if (ds.type === 'view') dsAttrs.push('type="DATA_BASE_VIEW"');
      lines.push(`    <DataSource ${dsAttrs.join(' ')}>`);
      lines.push(`      <resourceUri>${escapeXmlText(ds.resourceUri || ds.id)}</resourceUri>`);
      lines.push('    </DataSource>');
    }
    lines.push('  </dataSources>');
  }

  // <calculationViews>
  if (model.calculationViews.length === 0) {
    lines.push('  <calculationViews/>');
  } else {
    lines.push('  <calculationViews>');
    for (const node of model.calculationViews) {
      serializeCalcViewNode(node, lines);
    }
    lines.push('  </calculationViews>');
  }

  // <logicalModel>
  const lmAttr = rootNodeId ? ` id="${escapeXmlAttr(rootNodeId)}"` : '';
  lines.push(`  <logicalModel${lmAttr}>`);

  if (model.logicalModel.attributes.length === 0) {
    lines.push('    <attributes/>');
  } else {
    lines.push('    <attributes>');
    model.logicalModel.attributes.forEach((attr, idx) => {
      const order = idx + 1;
      const aParts = [`id="${escapeXmlAttr(attr.id)}"`, `order="${order}"`];
      if (attr.isKey) aParts.push('key="true"');
      lines.push(`      <attribute ${aParts.join(' ')}>`);
      if (attr.label) {
        lines.push(`        <descriptions defaultDescription="${escapeXmlAttr(attr.label)}"/>`);
      }
      if (rootNodeId) {
        lines.push(
          `        <keyMapping columnObjectName="${escapeXmlAttr(rootNodeId)}" columnName="${escapeXmlAttr(attr.sourceColumn || attr.id)}"/>`
        );
      }
      lines.push('      </attribute>');
    });
    lines.push('    </attributes>');
  }

  lines.push('    <calculatedAttributes/>');

  if (model.logicalModel.measures.length === 0) {
    lines.push('    <baseMeasures/>');
  } else {
    lines.push('    <baseMeasures>');
    const baseOrder = model.logicalModel.attributes.length;
    model.logicalModel.measures.forEach((meas, idx) => {
      const order = baseOrder + idx + 1;
      const agg = meas.aggregationType || 'sum';
      lines.push(
        `      <measure id="${escapeXmlAttr(meas.id)}" order="${order}" aggregationType="${escapeXmlAttr(agg)}">`
      );
      if (meas.label) {
        lines.push(`        <descriptions defaultDescription="${escapeXmlAttr(meas.label)}"/>`);
      }
      if (rootNodeId) {
        lines.push(
          `        <measureMapping columnObjectName="${escapeXmlAttr(rootNodeId)}" columnName="${escapeXmlAttr(meas.sourceColumn || meas.id)}"/>`
        );
      }
      lines.push('      </measure>');
    });
    lines.push('    </baseMeasures>');
  }

  lines.push('    <calculatedMeasures/>');
  lines.push('    <restrictedMeasures/>');
  lines.push('  </logicalModel>');
  lines.push('</Calculation:scenario>');

  return `${lines.join('\n')}\n`;
}

function serializeCalcViewNode(node: CalcViewNode, lines: string[]): void {
  const attrs: string[] = [
    `xsi:type="${getXsiType(node.type)}"`,
    `id="${escapeXmlAttr(node.id)}"`,
  ];

  if (node.filterExpression) {
    attrs.push('filterExpressionLanguage="SQL"');
  }

  if (node.type === 'join' && node.joinConfig) {
    attrs.push(`joinType="${escapeXmlAttr(node.joinConfig.joinType)}"`);
    attrs.push(`cardinality="${serializeCardinality(node.joinConfig.cardinality)}"`);
  }

  lines.push(`    <calculationView ${attrs.join(' ')}>`);
  if (node.description) {
    lines.push(`      <descriptions defaultDescription="${escapeXmlAttr(node.description)}"/>`);
  }

  // Clone per-input mappings so we can inject join-key mappings cleanly without mutating model
  const serializedInputs: Array<{ node: string; mappings: CalcViewColumnMapping[] }> =
    node.inputs.map((inp) => ({
      node: inp.node,
      mappings: inp.mappings.map((m) => ({ ...m })),
    }));

  // If single input and mappings were left empty while outputColumns exist, emit direct mappings
  if (serializedInputs.length === 1 && serializedInputs[0].mappings.length === 0) {
    for (const col of node.outputColumns) {
      serializedInputs[0].mappings.push({
        type: 'attribute',
        source: col.sourceColumn || col.id,
        target: col.id,
      });
    }
  }

  const extraHiddenViewAttrs: string[] = [];
  const joinAttrNames: string[] = [];

  if (node.type === 'join' && node.joinConfig) {
    for (const cond of node.joinConfig.conditions) {
      if (!cond.leftColumn || !cond.rightColumn) continue;
      if (cond.leftColumn === cond.rightColumn) {
        joinAttrNames.push(cond.leftColumn);
        for (const si of serializedInputs.slice(0, 2)) {
          if (!si.mappings.some((m) => m.target === cond.leftColumn)) {
            si.mappings.push({
              type: 'attribute',
              source: cond.leftColumn,
              target: cond.leftColumn,
            });
          }
        }
      } else {
        // Synthesize hidden JOIN$LEFT$RIGHT attribute so both hana-cli and hdb_artifacts.rs
        // resolve left_col and right_col unambiguously without colliding with output aliases.
        const syntheticId = `JOIN$${cond.leftColumn}$${cond.rightColumn}`;
        if (!extraHiddenViewAttrs.includes(syntheticId)) {
          extraHiddenViewAttrs.push(syntheticId);
        }
        if (serializedInputs[0] && !serializedInputs[0].mappings.some((m) => m.target === syntheticId)) {
          serializedInputs[0].mappings.push({
            type: 'attribute',
            source: cond.leftColumn,
            target: syntheticId,
          });
        }
        if (serializedInputs[1] && !serializedInputs[1].mappings.some((m) => m.target === syntheticId)) {
          serializedInputs[1].mappings.push({
            type: 'attribute',
            source: cond.rightColumn,
            target: syntheticId,
          });
        }
        joinAttrNames.push(syntheticId);
      }
    }
  }

  // <viewAttributes>
  if (node.outputColumns.length === 0 && extraHiddenViewAttrs.length === 0) {
    lines.push('      <viewAttributes/>');
  } else {
    lines.push('      <viewAttributes>');
    for (const col of node.outputColumns) {
      const vaAttrs = [`id="${escapeXmlAttr(col.id)}"`];
      if (col.dataType) vaAttrs.push(`datatype="${escapeXmlAttr(col.dataType)}"`);
      if (col.aggregationType) vaAttrs.push(`aggregationType="${escapeXmlAttr(col.aggregationType)}"`);
      if (col.hidden) vaAttrs.push('hidden="true"');
      if (col.label) {
        lines.push(`        <viewAttribute ${vaAttrs.join(' ')}>`);
        lines.push(`          <descriptions defaultDescription="${escapeXmlAttr(col.label)}"/>`);
        lines.push('        </viewAttribute>');
      } else {
        lines.push(`        <viewAttribute ${vaAttrs.join(' ')}/>`);
      }
    }
    for (const hid of extraHiddenViewAttrs) {
      lines.push(`        <viewAttribute id="${escapeXmlAttr(hid)}" hidden="true"/>`);
    }
    lines.push('      </viewAttributes>');
  }

  lines.push('      <calculatedViewAttributes/>');

  // <input node="#...">
  for (const inp of serializedInputs) {
    const nodeRef = `#${inp.node}`;
    if (inp.mappings.length === 0) {
      lines.push(`      <input node="${escapeXmlAttr(nodeRef)}"/>`);
    } else {
      lines.push(`      <input node="${escapeXmlAttr(nodeRef)}">`);
      for (const m of inp.mappings) {
        if (m.type === 'constant') {
          lines.push(
            `        <mapping xsi:type="Calculation:ConstantAttributeMapping" target="${escapeXmlAttr(m.target)}" null="${m.isNull ? 'true' : 'false'}" value="${escapeXmlAttr(m.isNull ? '' : (m.constantValue ?? ''))}"/>`
          );
        } else {
          lines.push(
            `        <mapping xsi:type="Calculation:AttributeMapping" target="${escapeXmlAttr(m.target)}" source="${escapeXmlAttr(m.source || m.target)}"/>`
          );
        }
      }
      lines.push('      </input>');
    }
  }

  if (node.filterExpression) {
    lines.push(`      <filter>${escapeXmlText(node.filterExpression)}</filter>`);
  }

  for (const jName of joinAttrNames) {
    lines.push(`      <joinAttribute name="${escapeXmlAttr(jName)}"/>`);
  }

  lines.push('    </calculationView>');
}

/* ─── Workspace Data Source Discovery (.csv, .cds, .hdbtable) ─────────────── */

function isNumericHanaType(rawType?: string): boolean {
  if (!rawType) return false;
  const up = rawType.toUpperCase();
  return (
    up.includes('DECIMAL') ||
    up.includes('DOUBLE') ||
    up.includes('FLOAT') ||
    up.includes('REAL') ||
    up.includes('INT') ||
    up.includes('NUMBER')
  );
}

function mapCdsTypeToHana(rawType: string): string {
  const clean = rawType.trim().replace(/\([^)]*\)/g, '').toLowerCase();
  switch (clean) {
    case 'integer':
    case 'integer64':
    case 'int16':
    case 'int32':
    case 'int64':
    case 'uint8':
      return 'INTEGER';
    case 'decimal':
    case 'decimalfloat':
      return 'DECIMAL';
    case 'double':
      return 'DOUBLE';
    case 'boolean':
      return 'BOOLEAN';
    case 'date':
      return 'DATE';
    case 'time':
      return 'TIME';
    case 'datetime':
    case 'timestamp':
      return 'TIMESTAMP';
    case 'uuid':
      return 'NVARCHAR(36)';
    default:
      return 'NVARCHAR';
  }
}

function stripCdsComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ');
}

function normalizeCsvTableName(fileName: string): string {
  const base = (fileName.split('/').pop() ?? fileName).replace(/\.csv$/i, '');
  // CAP CSV convention: `app.interactions-Headers.csv` -> `APP_INTERACTIONS_HEADERS`
  return base.replace(/[.\-\s]+/g, '_').toUpperCase();
}

function parseCsvHeaderColumns(content: string): CalcViewDataSourceColumn[] {
  const firstLine = content
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!firstLine) return [];
  const delimiter = firstLine.includes(';') ? ';' : ',';
  const cols: CalcViewDataSourceColumn[] = [];
  const seen = new Set<string>();
  for (const part of firstLine.split(delimiter)) {
    const cleaned = part.trim().replace(/^["']+|["']+$/g, '');
    if (!cleaned) continue;
    const key = cleaned.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cols.push({
      name: cleaned,
      isKey: key === 'ID' || key.endsWith('_ID'),
    });
  }
  return cols;
}

function extractBraceBlock(src: string, openBraceIdx: number): { body: string; endIdx: number } | null {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = openBraceIdx; i < src.length; i++) {
    const ch = src[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          return { body: src.slice(openBraceIdx + 1, i), endIdx: i };
        }
      }
    }
  }
  return null;
}

function parseCdsEntities(content: string): Array<{ tableName: string; columns: CalcViewDataSourceColumn[] }> {
  const cleaned = stripCdsComments(content);
  const nsMatch = /\bnamespace\s+([A-Za-z_][A-Za-z0-9_.]*)\s*;/i.exec(cleaned);
  const namespace = nsMatch ? nsMatch[1] : '';

  const results: Array<{ tableName: string; columns: CalcViewDataSourceColumn[] }> = [];

  // Skip service blocks (projections/views); parse db entity declarations
  // Match `entity <Name> [: aspect1, aspect2] { ... }`
  const entityRe = /\bentity\s+([A-Za-z_][A-Za-z0-9_.]*)(?:\s*:\s*([^{;]+?))?\s*\{/gi;
  let match: RegExpExecArray | null;
  while ((match = entityRe.exec(cleaned)) !== null) {
    const entityName = match[1];
    const aspectsRaw = match[2] ?? '';
    const openBraceIdx = match.index + match[0].length - 1;
    const block = extractBraceBlock(cleaned, openBraceIdx);
    if (!block) continue;

    // Skip `entity X as projection on ...` (handled by regex not matching `as projection`, extra safety check)
    if (/\bas\s+(?:projection|select)\b/i.test(aspectsRaw)) continue;

    const fullName = namespace && !entityName.includes('.')
      ? `${namespace}.${entityName}`
      : entityName;
    const tableName = fullName.replace(/\./g, '_').toUpperCase();

    const columns: CalcViewDataSourceColumn[] = [];
    const seen = new Set<string>();
    const addCol = (col: CalcViewDataSourceColumn) => {
      const key = col.name.toUpperCase();
      if (seen.has(key)) return;
      seen.add(key);
      columns.push(col);
    };

    // Standard CAP aspects
    if (/\bcuid\b/i.test(aspectsRaw)) {
      addCol({ name: 'ID', dataType: 'NVARCHAR(36)', isKey: true });
    }
    if (/\bmanaged\b/i.test(aspectsRaw)) {
      addCol({ name: 'CREATEDAT', dataType: 'TIMESTAMP' });
      addCol({ name: 'CREATEDBY', dataType: 'NVARCHAR' });
      addCol({ name: 'MODIFIEDAT', dataType: 'TIMESTAMP' });
      addCol({ name: 'MODIFIEDBY', dataType: 'NVARCHAR' });
    }

    // Parse semicolon-separated field declarations inside entity body
    const statements = block.body.split(';');
    for (const rawStmt of statements) {
      // Strip leading @annotations (e.g. @title: '...' or @(UI.Hidden: true))
      const stmt = rawStmt
        .replace(/@\([^)]*\)/g, ' ')
        .replace(/@[A-Za-z0-9_.]+\s*(?::\s*(?:'[^']*'|"[^"]*"|\S+))?/g, ' ')
        .trim();
      if (!stmt) continue;
      if (/^(?:virtual|action|function)\b/i.test(stmt)) continue;

      const fieldMatch = /^(key\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([\s\S]+)$/i.exec(stmt);
      if (!fieldMatch) continue;
      const isKey = Boolean(fieldMatch[1]);
      const fieldName = fieldMatch[2];
      const typeSpec = fieldMatch[3].trim();

      // Composition of many -> back-link, no column on this table
      if (/^composition\s+of\s+many\b/i.test(typeSpec)) continue;
      // Association to many -> back-link
      if (/^association\s+to\s+many\b/i.test(typeSpec)) continue;
      // Unmanaged association with explicit `on` condition -> no generated FK column
      if (/^association\s+to\b/i.test(typeSpec) && /\bon\b/i.test(typeSpec)) continue;

      if (/^association\s+to\b/i.test(typeSpec)) {
        const fkName = `${fieldName.toUpperCase()}_ID`;
        addCol({ name: fkName, dataType: 'INTEGER', isKey });
        continue;
      }

      if (/^(?:sap\.common\.)?Country\b/i.test(typeSpec) || /^(?:sap\.common\.)?Currency\b/i.test(typeSpec)) {
        addCol({ name: `${fieldName.toUpperCase()}_CODE`, dataType: 'NVARCHAR(3)', isKey });
        continue;
      }

      // Remove `default ...`, `not null`, `localized`
      const cleanType = typeSpec
        .replace(/^localized\s+/i, '')
        .split(/\s+(?:default|not\s+null|null)\b/i)[0]
        .trim();
      const hanaType = mapCdsTypeToHana(cleanType);
      addCol({
        name: fieldName.toUpperCase(),
        dataType: hanaType,
        isKey,
        isNumeric: isNumericHanaType(hanaType),
      });
    }

    if (columns.length > 0) {
      results.push({ tableName, columns });
    }
    entityRe.lastIndex = block.endIdx + 1;
  }

  return results;
}

function parseHdbTable(content: string): Array<{ tableName: string; columns: CalcViewDataSourceColumn[] }> {
  const m = /\bTABLE\s+"?([A-Za-z0-9_.:-]+)"?\s*\(([\s\S]*?)\)/i.exec(content);
  if (!m) return [];
  const tableName = cleanResourceUri(m[1]).toUpperCase();
  const body = m[2];
  const cols: CalcViewDataSourceColumn[] = [];
  for (const part of body.split(',')) {
    const trimmed = part.trim();
    if (!trimmed || /^PRIMARY\s+KEY\b/i.test(trimmed)) continue;
    const cm = /^"?([A-Za-z_][A-Za-z0-9_]*)"?\s+([A-Za-z0-9_]+(?:\([^)]*\))?)/i.exec(trimmed);
    if (!cm) continue;
    const dt = cm[2].toUpperCase();
    cols.push({
      name: cm[1].toUpperCase(),
      dataType: dt,
      isNumeric: isNumericHanaType(dt),
    });
  }
  return cols.length > 0 ? [{ tableName, columns: cols }] : [];
}

export function discoverWorkspaceDataSources(
  files: Array<{ name: string; content: string }>
): DiscoveredDataSource[] {
  const byTable = new Map<string, DiscoveredDataSource>();

  const upsertTable = (
    tableName: string,
    fileName: string,
    cols: CalcViewDataSourceColumn[],
    preferIncomingCase: boolean
  ) => {
    const key = tableName.toUpperCase();
    let entry = byTable.get(key);
    if (!entry) {
      entry = {
        id: key,
        resourceUri: key,
        sourceFiles: [],
        columns: [],
      };
      byTable.set(key, entry);
    }
    if (!entry.sourceFiles.includes(fileName)) {
      entry.sourceFiles.push(fileName);
    }
    for (const incoming of cols) {
      const existing = entry.columns.find(
        (c) => c.name.toUpperCase() === incoming.name.toUpperCase()
      );
      if (!existing) {
        entry.columns.push({ ...incoming });
      } else {
        if (preferIncomingCase) existing.name = incoming.name;
        if (!existing.dataType && incoming.dataType) existing.dataType = incoming.dataType;
        if (incoming.isKey) existing.isKey = true;
        if (incoming.isNumeric !== undefined) existing.isNumeric = incoming.isNumeric;
      }
    }
  };

  // Pass 1: .cds and .hdbtable definitions (rich types & keys)
  for (const file of files) {
    const low = file.name.toLowerCase();
    if (low.endsWith('.cds')) {
      for (const ent of parseCdsEntities(file.content)) {
        upsertTable(ent.tableName, file.name, ent.columns, false);
      }
    } else if (low.endsWith('.hdbtable')) {
      for (const tbl of parseHdbTable(file.content)) {
        upsertTable(tbl.tableName, file.name, tbl.columns, false);
      }
    }
  }

  // Pass 2: .csv seed files (exact physical header columns!)
  for (const file of files) {
    const low = file.name.toLowerCase();
    if (!low.endsWith('.csv')) continue;
    const cols = parseCsvHeaderColumns(file.content);
    if (cols.length === 0) continue;
    const tableName = normalizeCsvTableName(file.name);
    upsertTable(tableName, file.name, cols, true);
  }

  return Array.from(byTable.values()).sort((a, b) => a.id.localeCompare(b.id));
}

/* ─── Column Resolution & Semantic Propagation ────────────────────────────── */

export function getNodeOutputColumns(
  model: CalcViewModel,
  nodeId: string,
  discovered: DiscoveredDataSource[]
): CalcViewDataSourceColumn[] {
  const ds = model.dataSources.find((d) => d.id === nodeId);
  if (ds) {
    const match = discovered.find(
      (d) =>
        d.id.toUpperCase() === ds.resourceUri.toUpperCase() ||
        d.id.toUpperCase() === ds.id.toUpperCase()
    );
    const merged: CalcViewDataSourceColumn[] = [];
    const seen = new Set<string>();
    for (const c of match?.columns ?? []) {
      const k = c.name.toUpperCase();
      if (!seen.has(k)) {
        seen.add(k);
        merged.push({ ...c });
      }
    }
    for (const c of ds.columns) {
      const k = c.name.toUpperCase();
      if (!seen.has(k)) {
        seen.add(k);
        merged.push({ ...c });
      }
    }
    return merged;
  }

  const cv = model.calculationViews.find((n) => n.id === nodeId);
  if (cv) {
    if (cv.outputColumns.length > 0) {
      return cv.outputColumns
        .filter((c) => !c.hidden)
        .map((c) => ({
          name: c.id,
          dataType: c.dataType,
          isNumeric: Boolean(c.aggregationType) || isNumericHanaType(c.dataType),
        }));
    }
    // Fallback: collect upstream columns if outputColumns haven't been selected yet
    const out: CalcViewDataSourceColumn[] = [];
    const seen = new Set<string>();
    for (const inp of cv.inputs) {
      for (const col of getNodeOutputColumns(model, inp.node, discovered)) {
        const k = col.name.toUpperCase();
        if (!seen.has(k)) {
          seen.add(k);
          out.push(col);
        }
      }
    }
    return out;
  }

  return [];
}

function looksLikeMeasure(colName: string, dataType?: string, agg?: CalcViewAggregationType): boolean {
  if (agg) return true;
  const up = colName.toUpperCase();
  if (up === 'ID' || up.endsWith('_ID') || up.endsWith('CODE') || up.endsWith('_CODE')) {
    return false;
  }
  if (isNumericHanaType(dataType)) return true;
  return /(AMOUNT|FEE|PRICE|TOTAL|REVENUE|COST|QTY|QUANTITY|STOCK|COUNT|SCORE|SUM)/i.test(up);
}

export function propagateOutputsToSemantics(
  model: CalcViewModel,
  fromNodeId?: string,
  discovered: DiscoveredDataSource[] = []
): CalcViewModel {
  const sourceNodeId = fromNodeId || resolveRootOutputNodeId(model);
  if (!sourceNodeId) return model;

  const cols = getNodeOutputColumns(model, sourceNodeId, discovered);
  const existingAttrs = new Map(model.logicalModel.attributes.map((a) => [a.id.toUpperCase(), a]));
  const existingMeasures = new Map(model.logicalModel.measures.map((m) => [m.id.toUpperCase(), m]));

  const nextAttributes: CalcViewSemanticAttribute[] = [];
  const nextMeasures: CalcViewSemanticMeasure[] = [];

  const cvNode = model.calculationViews.find((n) => n.id === sourceNodeId);
  const cvColMeta = new Map((cvNode?.outputColumns ?? []).map((c) => [c.id.toUpperCase(), c]));

  for (const col of cols) {
    const key = col.name.toUpperCase();
    const prevAttr = existingAttrs.get(key);
    const prevMeas = existingMeasures.get(key);
    const meta = cvColMeta.get(key);

    if (prevMeas && model.dataCategory !== 'DIMENSION') {
      nextMeasures.push({
        ...prevMeas,
        id: col.name,
        sourceColumn: col.name,
      });
    } else if (prevAttr) {
      nextAttributes.push({
        ...prevAttr,
        id: col.name,
        sourceColumn: col.name,
      });
    } else if (
      model.dataCategory === 'CUBE' &&
      looksLikeMeasure(col.name, col.dataType, meta?.aggregationType)
    ) {
      nextMeasures.push({
        id: col.name,
        sourceColumn: col.name,
        aggregationType: meta?.aggregationType ?? 'sum',
        label: meta?.label,
      });
    } else {
      nextAttributes.push({
        id: col.name,
        sourceColumn: col.name,
        isKey: col.isKey || key === 'ID',
        label: meta?.label,
      });
    }
  }

  return {
    ...model,
    outputNodeId: sourceNodeId,
    logicalModel: {
      attributes: nextAttributes,
      measures: nextMeasures,
    },
  };
}

/* ─── Graph Mutation Helpers ──────────────────────────────────────────────── */

export function generateUniqueNodeId(model: CalcViewModel, prefix: string): string {
  const used = new Set([
    ...model.dataSources.map((d) => d.id.toUpperCase()),
    ...model.calculationViews.map((n) => n.id.toUpperCase()),
  ]);
  if (!used.has(prefix.toUpperCase())) return prefix;
  let i = 1;
  while (used.has(`${prefix}_${i}`.toUpperCase())) i++;
  return `${prefix}_${i}`;
}

export function addDataSourceNode(
  model: CalcViewModel,
  resourceUri: string,
  discovered: DiscoveredDataSource[]
): { model: CalcViewModel; newNodeId: string } {
  const cleanUri = cleanResourceUri(resourceUri) || 'TABLE_1';
  const id = generateUniqueNodeId(model, cleanUri);
  const disc = discovered.find((d) => d.id.toUpperCase() === cleanUri.toUpperCase());
  const nextDs: CalcViewDataSource = {
    id,
    resourceUri: cleanUri,
    type: 'table',
    columns: disc ? disc.columns.map((c) => ({ ...c })) : [],
  };
  const nextModel: CalcViewModel = {
    ...model,
    dataSources: [...model.dataSources, nextDs],
    outputNodeId: model.outputNodeId || (model.calculationViews.length === 0 ? id : model.outputNodeId),
  };
  return { model: nextModel, newNodeId: id };
}

export function addCalcViewNode(
  model: CalcViewModel,
  type: CalcViewNodeType,
  selectedNodeId?: string
): { model: CalcViewModel; newNodeId: string } {
  const prefixMap: Record<CalcViewNodeType, string> = {
    join: 'Join',
    projection: 'Projection',
    aggregation: 'Aggregation',
    union: 'Union',
  };
  const id = generateUniqueNodeId(model, `${prefixMap[type]}_1`.replace(/_1$/, ''));

  // Smart default input wiring
  const inputs: CalcViewNodeInput[] = [];
  const allSources = [
    ...model.dataSources.map((d) => d.id),
    ...model.calculationViews.map((n) => n.id),
  ];

  if (type === 'join' || type === 'union') {
    const consumed = new Set<string>();
    for (const n of model.calculationViews) {
      for (const inp of n.inputs) consumed.add(inp.node);
    }
    const freeSources = allSources.filter((s) => !consumed.has(s));
    const candidates = freeSources.length >= 2 ? freeSources.slice(0, 2) : allSources.slice(0, 2);
    for (const cand of candidates) {
      inputs.push({ node: cand, mappings: [] });
    }
  } else {
    const preferred =
      selectedNodeId && selectedNodeId !== SEMANTICS_NODE_ID && allSources.includes(selectedNodeId)
        ? selectedNodeId
        : model.outputNodeId && allSources.includes(model.outputNodeId)
        ? model.outputNodeId
        : allSources[allSources.length - 1];
    if (preferred) {
      inputs.push({ node: preferred, mappings: [] });
    }
  }

  const newNode: CalcViewNode = {
    id,
    type,
    inputs,
    outputColumns: [],
    ...(type === 'join'
      ? {
          joinConfig: {
            joinType: 'inner',
            cardinality: '1..N',
            conditions: [],
          },
        }
      : {}),
  };

  const nextModel: CalcViewModel = {
    ...model,
    calculationViews: [...model.calculationViews, newNode],
    outputNodeId: id,
  };

  return { model: nextModel, newNodeId: id };
}

export function removeGraphNode(model: CalcViewModel, nodeId: string): CalcViewModel {
  const dataSources = model.dataSources.filter((d) => d.id !== nodeId);
  const calculationViews = model.calculationViews
    .filter((n) => n.id !== nodeId)
    .map((n) => ({
      ...n,
      inputs: n.inputs.filter((inp) => inp.node !== nodeId),
      outputColumns: n.outputColumns.filter((c) => c.sourceNode !== nodeId),
    }));

  const nextOutputNodeId = resolveRootOutputNodeId({
    outputNodeId: model.outputNodeId === nodeId ? '' : model.outputNodeId,
    calculationViews,
    dataSources,
  });

  return {
    ...model,
    dataSources,
    calculationViews,
    outputNodeId: nextOutputNodeId,
  };
}

export function isDescendantNode(
  model: CalcViewModel,
  candidateId: string,
  ancestorId: string
): boolean {
  if (candidateId === ancestorId) return true;
  const visited = new Set<string>();
  const stack = [candidateId];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (visited.has(cur)) continue;
    visited.add(cur);
    const node = model.calculationViews.find((n) => n.id === cur);
    if (!node) continue;
    for (const inp of node.inputs) {
      if (inp.node === ancestorId) return true;
      stack.push(inp.node);
    }
  }
  return false;
}

/* ─── Bottom-to-Top Layered Graph Layout ──────────────────────────────────── */

export type CanvasNodeKind = 'semantics' | 'datasource' | CalcViewNodeType;

export interface PositionedGraphNode {
  id: string;
  label: string;
  kind: CanvasNodeKind;
  x: number;
  y: number;
  width: number;
  height: number;
  level: number;
  badge?: string;
  subtitle: string;
  columnSummary: string;
}

export interface GraphEdge {
  id: string;
  fromId: string;
  toId: string;
  path: string;
  portLabel?: string;
}

export interface CalcViewGraphLayout {
  nodes: PositionedGraphNode[];
  edges: GraphEdge[];
  width: number;
  height: number;
}

const NODE_W = 204;
const NODE_H = 74;
const H_GAP = 42;
const V_GAP = 64;
const PAD_X = 36;
const PAD_Y = 28;

export function computeCalcViewGraphLayout(
  model: CalcViewModel,
  discovered: DiscoveredDataSource[]
): CalcViewGraphLayout {
  const levels = new Map<string, number>();

  // Level 0 = Data Sources (bottom row)
  for (const ds of model.dataSources) {
    levels.set(ds.id, 0);
  }

  // Iteratively compute DAG levels for CalculationView nodes
  const cvById = new Map(model.calculationViews.map((n) => [n.id, n]));
  const computeLevel = (id: string, visiting = new Set<string>()): number => {
    if (levels.has(id)) return levels.get(id)!;
    if (visiting.has(id)) return 1;
    visiting.add(id);
    const node = cvById.get(id);
    if (!node) return 0;
    let lvl = node.type === 'join' || node.type === 'union' ? 1 : 2;
    if (node.inputs.length > 0) {
      let maxInputLvl = -1;
      for (const inp of node.inputs) {
        maxInputLvl = Math.max(maxInputLvl, computeLevel(inp.node, visiting));
      }
      lvl = maxInputLvl + 1;
    }
    levels.set(id, lvl);
    return lvl;
  };

  for (const cv of model.calculationViews) {
    computeLevel(cv.id);
  }

  // Compress unused empty levels so vertical spacing stays compact
  const usedLevels = Array.from(new Set(levels.values())).sort((a, b) => a - b);
  const compactMap = new Map<number, number>();
  usedLevels.forEach((lvl, idx) => compactMap.set(lvl, idx));
  for (const [id, lvl] of levels.entries()) {
    levels.set(id, compactMap.get(lvl) ?? lvl);
  }

  const maxDataLevel = usedLevels.length > 0 ? usedLevels.length - 1 : -1;
  const semanticsLevel = maxDataLevel + 1;
  levels.set(SEMANTICS_NODE_ID, semanticsLevel);

  // Group nodes by level (bottom-to-top: level 0 at bottom, semanticsLevel at top)
  const rows = new Map<number, string[]>();
  const pushRow = (lvl: number, id: string) => {
    const arr = rows.get(lvl) ?? [];
    arr.push(id);
    rows.set(lvl, arr);
  };
  for (const ds of model.dataSources) pushRow(levels.get(ds.id) ?? 0, ds.id);
  for (const cv of model.calculationViews) pushRow(levels.get(cv.id) ?? 1, cv.id);
  pushRow(semanticsLevel, SEMANTICS_NODE_ID);

  const maxColsInRow = Math.max(1, ...Array.from(rows.values()).map((r) => r.length));
  const totalWidth = Math.max(
    460,
    PAD_X * 2 + maxColsInRow * NODE_W + (maxColsInRow - 1) * H_GAP
  );
  const numRows = semanticsLevel + 1;
  const totalHeight = Math.max(
    300,
    PAD_Y * 2 + numRows * NODE_H + Math.max(0, numRows - 1) * V_GAP
  );

  const positioned: PositionedGraphNode[] = [];
  const byId = new Map<string, PositionedGraphNode>();

  for (let lvl = semanticsLevel; lvl >= 0; lvl--) {
    const rowIds = rows.get(lvl) ?? [];
    const rowIdxFromTop = semanticsLevel - lvl;
    const y = PAD_Y + rowIdxFromTop * (NODE_H + V_GAP);
    const rowWidth = rowIds.length * NODE_W + Math.max(0, rowIds.length - 1) * H_GAP;
    const startX = Math.round((totalWidth - rowWidth) / 2);

    rowIds.forEach((id, idx) => {
      const x = startX + idx * (NODE_W + H_GAP);
      let nodeInfo: PositionedGraphNode;

      if (id === SEMANTICS_NODE_ID) {
        const attrCount = model.logicalModel.attributes.length;
        const measCount = model.logicalModel.measures.length;
        nodeInfo = {
          id,
          label: 'Semantics',
          kind: 'semantics',
          x,
          y,
          width: NODE_W,
          height: NODE_H,
          level: lvl,
          badge: model.dataCategory,
          subtitle: model.id || 'Logical Model',
          columnSummary: `${attrCount} attr · ${measCount} meas`,
        };
      } else {
        const ds = model.dataSources.find((d) => d.id === id);
        if (ds) {
          const cols = getNodeOutputColumns(model, ds.id, discovered);
          nodeInfo = {
            id: ds.id,
            label: ds.id,
            kind: 'datasource',
            x,
            y,
            width: NODE_W,
            height: NODE_H,
            level: lvl,
            subtitle: ds.resourceUri !== ds.id ? ds.resourceUri : 'Data Source',
            columnSummary: `${cols.length} ${cols.length === 1 ? 'col' : 'cols'}`,
          };
        } else {
          const cv = cvById.get(id)!;
          const badge =
            cv.type === 'join' && cv.joinConfig
              ? `${cv.joinConfig.joinType} · ${cv.joinConfig.cardinality}`
              : cv.filterExpression
              ? 'filtered'
              : undefined;
          const subtitleMap: Record<CalcViewNodeType, string> = {
            join: 'Join View',
            projection: 'Projection',
            aggregation: 'Aggregation',
            union: 'Union',
          };
          const colCount = cv.outputColumns.filter((c) => !c.hidden).length;
          nodeInfo = {
            id: cv.id,
            label: cv.id,
            kind: cv.type,
            x,
            y,
            width: NODE_W,
            height: NODE_H,
            level: lvl,
            badge,
            subtitle: subtitleMap[cv.type],
            columnSummary: `${colCount} ${colCount === 1 ? 'col' : 'cols'}`,
          };
        }
      }

      positioned.push(nodeInfo);
      byId.set(nodeInfo.id, nodeInfo);
    });
  }

  // Compute smooth bottom-to-top cubic Bezier edges
  const edges: GraphEdge[] = [];
  const makeEdge = (
    from: PositionedGraphNode,
    to: PositionedGraphNode,
    targetPortOffsetRatio = 0.5,
    portLabel?: string
  ): GraphEdge => {
    const x1 = from.x + from.width / 2;
    const y1 = from.y;
    const x2 = to.x + to.width * targetPortOffsetRatio;
    const y2 = to.y + to.height;
    const dy = Math.max(24, Math.abs(y1 - y2) * 0.52);
    const path = `M ${x1} ${y1} C ${x1} ${y1 - dy}, ${x2} ${y2 + dy}, ${x2} ${y2}`;
    return {
      id: `${from.id}->${to.id}${portLabel ? `:${portLabel}` : ''}`,
      fromId: from.id,
      toId: to.id,
      path,
      portLabel,
    };
  };

  for (const cv of model.calculationViews) {
    const target = byId.get(cv.id);
    if (!target) continue;
    const inputCount = cv.inputs.length;
    cv.inputs.forEach((inp, idx) => {
      const source = byId.get(inp.node);
      if (!source) return;
      const ratio =
        inputCount === 1
          ? 0.5
          : inputCount === 2
          ? idx === 0
            ? 0.3
            : 0.7
          : (idx + 1) / (inputCount + 1);
      const portLabel = cv.type === 'join' ? (idx === 0 ? 'L' : idx === 1 ? 'R' : undefined) : undefined;
      edges.push(makeEdge(source, target, ratio, portLabel));
    });
  }

  const rootId = resolveRootOutputNodeId(model);
  const rootPos = rootId ? byId.get(rootId) : undefined;
  const semPos = byId.get(SEMANTICS_NODE_ID);
  if (rootPos && semPos) {
    edges.push(makeEdge(rootPos, semPos, 0.5));
  }

  return {
    nodes: positioned,
    edges,
    width: totalWidth,
    height: totalHeight,
  };
}
