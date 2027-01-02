// hugo/assets/js/calc-view-model.ts
//
// Zero-dependency, strict-CSP SAP HANA Cloud `.hdbcalculationview` XML parser,
// graph model, workspace Data Source discovery, propagation helpers, and XML serializer.
// Compatible with both `hana-cli` Calculation View Editor and `sap-cap-playground`'s
// `hdb_artifacts.rs` WebAssembly evaluator.

export type CalcDataCategory = 'DIMENSION' | 'CUBE' | 'DEFAULT';
export type CalcDimensionType = 'STANDARD' | 'TIME' | '';
export type CalcNodeType = 'join' | 'projection' | 'aggregation' | 'union';
export type CalcJoinType = 'inner' | 'leftOuter' | 'rightOuter' | 'fullOuter';
export type CalcJoinCardinality = '1..1' | '1..N' | 'N..1' | 'N..M';

export interface CalcDataSource {
  id: string;
  resourceUri: string;
}

export interface CalcColumnMapping {
  source: string;
  target: string;
}

export interface CalcNodeInput {
  node: string;
  mappings: CalcColumnMapping[];
}

export interface CalcJoinCondition {
  leftColumn: string;
  rightColumn: string;
}

export interface CalcViewNode {
  id: string;
  type: CalcNodeType;
  joinType?: CalcJoinType;
  cardinality?: CalcJoinCardinality;
  joinConditions?: CalcJoinCondition[];
  inputs: CalcNodeInput[];
  viewAttributes: string[];
  filter?: string;
}

export interface CalcSemanticsColumn {
  id: string;
  sourceColumn: string;
  kind: 'attribute' | 'measure';
  aggregationType?: string;
  isKey?: boolean;
}

export interface CalcViewModel {
  id: string;
  dataCategory: CalcDataCategory;
  dimensionType: CalcDimensionType;
  dataSources: CalcDataSource[];
  nodes: CalcViewNode[];
  rootNodeId: string;
  semanticsColumns: CalcSemanticsColumn[];
}

export interface DiscoveredDataSource {
  name: string;
  columns: string[];
  source: 'csv' | 'cds';
}

export function isCalcViewFile(fileName: string, langHint?: string): boolean {
  const low = (fileName || '').toLowerCase().trim();
  const hint = (langHint || '').toLowerCase().trim();
  return low.endsWith('.hdbcalculationview') || hint === 'hdbcalculationview';
}

// ---------------------------------------------------------------------------
// Pure-TS XML Scanner & Entity Escaping (works identically in browser & Node)
// ---------------------------------------------------------------------------

interface XmlElementNode {
  name: string;
  localName: string;
  attrs: Record<string, string>;
  children: XmlElementNode[];
  text: string;
}

function unescapeXml(raw: string): string {
  return raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&amp;/g, '&');
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function xmlLocalName(tagName: string): string {
  const idx = tagName.indexOf(':');
  return idx === -1 ? tagName : tagName.slice(idx + 1);
}

function parseXmlAttributes(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z_:][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrText)) !== null) {
    const key = m[1];
    const val = unescapeXml(m[2] !== undefined ? m[2] : (m[3] ?? ''));
    attrs[key] = val;
    const local = xmlLocalName(key);
    if (local !== key && !(local in attrs)) {
      attrs[local] = val;
    }
  }
  return attrs;
}

function parseXmlTree(xml: string): XmlElementNode[] {
  const roots: XmlElementNode[] = [];
  const stack: XmlElementNode[] = [];
  const len = xml.length;
  let i = 0;

  while (i < len) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) {
      if (stack.length > 0) {
        stack[stack.length - 1].text += unescapeXml(xml.slice(i));
      }
      break;
    }

    if (lt > i && stack.length > 0) {
      stack[stack.length - 1].text += unescapeXml(xml.slice(i, lt));
    }

    // Comment
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }

    // CDATA
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      const inner = end === -1 ? xml.slice(lt + 9) : xml.slice(lt + 9, end);
      if (stack.length > 0) {
        stack[stack.length - 1].text += inner;
      }
      i = end === -1 ? len : end + 3;
      continue;
    }

    // Processing instruction or DOCTYPE
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }
    if (xml.startsWith('<!', lt)) {
      const end = xml.indexOf('>', lt + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }

    // Find closing `>` respecting quoted attributes
    let gt = lt + 1;
    let quote: string | null = null;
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

    const inner = xml.slice(lt + 1, gt).trim();
    i = gt + 1;
    if (!inner) continue;

    // Closing tag
    if (inner.startsWith('/')) {
      const closeName = inner.slice(1).trim().toLowerCase();
      const closeLocal = xmlLocalName(closeName);
      for (let s = stack.length - 1; s >= 0; s--) {
        if (
          stack[s].name.toLowerCase() === closeName ||
          stack[s].localName.toLowerCase() === closeLocal
        ) {
          stack.length = s;
          break;
        }
      }
      continue;
    }

    const selfClosing = inner.endsWith('/');
    const body = selfClosing ? inner.slice(0, -1).trim() : inner;
    const nameMatch = body.match(/^([A-Za-z_:][A-Za-z0-9_.:-]*)/);
    if (!nameMatch) continue;

    const tagName = nameMatch[1];
    const attrPart = body.slice(tagName.length);
    const node: XmlElementNode = {
      name: tagName,
      localName: xmlLocalName(tagName),
      attrs: parseXmlAttributes(attrPart),
      children: [],
      text: '',
    };

    if (stack.length > 0) {
      stack[stack.length - 1].children.push(node);
    } else {
      roots.push(node);
    }

    if (!selfClosing) {
      stack.push(node);
    }
  }

  return roots;
}

function findDescendants(root: XmlElementNode, localNameLower: string): XmlElementNode[] {
  const out: XmlElementNode[] = [];
  const visit = (n: XmlElementNode) => {
    if (n.localName.toLowerCase() === localNameLower) {
      out.push(n);
    }
    for (const c of n.children) visit(c);
  };
  visit(root);
  return out;
}

function findFirstChild(parent: XmlElementNode, localNameLower: string): XmlElementNode | undefined {
  return parent.children.find((c) => c.localName.toLowerCase() === localNameLower);
}

function getAttrCI(attrs: Record<string, string>, ...names: string[]): string | undefined {
  for (const name of names) {
    if (attrs[name] !== undefined) return attrs[name];
    const low = name.toLowerCase();
    for (const [k, v] of Object.entries(attrs)) {
      if (k.toLowerCase() === low) return v;
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Normalization helpers
// ---------------------------------------------------------------------------

function normalizeDataCategory(raw?: string): CalcDataCategory {
  const up = (raw || '').trim().toUpperCase();
  if (up === 'CUBE') return 'CUBE';
  if (up === 'DIMENSION') return 'DIMENSION';
  if (up === 'DEFAULT') return 'DEFAULT';
  return 'DIMENSION';
}

function normalizeDimensionType(raw?: string): CalcDimensionType {
  const up = (raw || '').trim().toUpperCase();
  if (up === 'STANDARD') return 'STANDARD';
  if (up === 'TIME') return 'TIME';
  return '';
}

function normalizeJoinType(raw?: string): CalcJoinType {
  const low = (raw || '').trim().toLowerCase().replace(/[_-\s]/g, '');
  if (low === 'leftouter' || low === 'left') return 'leftOuter';
  if (low === 'rightouter' || low === 'right') return 'rightOuter';
  if (low === 'fullouter' || low === 'full') return 'fullOuter';
  return 'inner';
}

export function parseHanaCardinality(raw?: string): CalcJoinCardinality {
  const up = (raw || '').trim().toUpperCase();
  if (up === 'C1_1' || up === '1..1' || up === '1:1') return '1..1';
  if (up === 'C1_N' || up === '1..N' || up === '1:N' || up === '1..*') return '1..N';
  if (up === 'CN_1' || up === 'N..1' || up === 'N:1' || up === '*..1') return 'N..1';
  if (up === 'CN_N' || up === 'N..M' || up === 'N:M' || up === 'N..N' || up === '*..*') {
    return 'N..M';
  }
  return '1..1';
}

export function toHanaCardinality(card?: CalcJoinCardinality): string {
  switch (card) {
    case '1..N':
      return 'C1_N';
    case 'N..1':
      return 'CN_1';
    case 'N..M':
      return 'CN_N';
    case '1..1':
    default:
      return 'C1_1';
  }
}

function cleanNodeRef(raw: string): string {
  return raw.trim().replace(/^#+/, '').replace(/^["']|["']$/g, '').trim();
}

function cleanFileStem(raw?: string): string {
  if (!raw) return 'CALC_VIEW';
  const base = raw.replace(/\\/g, '/').split('/').pop() || raw;
  const stem = base.replace(/\.hdbcalculationview$/i, '').trim();
  return stem || 'CALC_VIEW';
}

function parseNodeType(rawType?: string): CalcNodeType {
  const low = (rawType || '').toLowerCase();
  if (low.includes('join')) return 'join';
  if (low.includes('aggregation')) return 'aggregation';
  if (low.includes('union')) return 'union';
  return 'projection';
}

function toXsiNodeType(type: CalcNodeType): string {
  switch (type) {
    case 'join':
      return 'Calculation:JoinView';
    case 'aggregation':
      return 'Calculation:AggregationView';
    case 'union':
      return 'Calculation:UnionView';
    case 'projection':
    default:
      return 'Calculation:ProjectionView';
  }
}

// ---------------------------------------------------------------------------
// 1. XML Parser -> CalcViewModel
// ---------------------------------------------------------------------------

export function parseCalcViewXml(xml: string, fallbackId?: string): CalcViewModel {
  const defaultId = cleanFileStem(fallbackId);
  const roots = parseXmlTree(xml || '');
  const scenario =
    roots.find((r) => {
      const low = r.localName.toLowerCase();
      return low === 'scenario' || low === 'calculationscenario';
    }) || roots[0];

  if (!scenario) {
    return {
      id: defaultId,
      dataCategory: 'DIMENSION',
      dimensionType: '',
      dataSources: [],
      nodes: [],
      rootNodeId: '',
      semanticsColumns: [],
    };
  }

  const rawScenarioId = getAttrCI(scenario.attrs, 'id');
  const scenarioId = rawScenarioId
    ? cleanNodeRef(rawScenarioId.split('/').pop() || rawScenarioId) || defaultId
    : defaultId;
  const dataCategory = normalizeDataCategory(getAttrCI(scenario.attrs, 'dataCategory'));
  const dimensionType = normalizeDimensionType(getAttrCI(scenario.attrs, 'dimensionType'));

  // Parse DataSources
  const dataSources: CalcDataSource[] = [];
  const seenDs = new Set<string>();
  for (const dsEl of findDescendants(scenario, 'datasource')) {
    const uriEl = findFirstChild(dsEl, 'resourceuri');
    const rawId = getAttrCI(dsEl.attrs, 'id') || '';
    const rawUri = uriEl ? uriEl.text.trim() : '';
    const id = cleanNodeRef(rawId || rawUri);
    const resourceUri = cleanNodeRef(rawUri || rawId);
    if (id && !seenDs.has(id.toUpperCase())) {
      seenDs.add(id.toUpperCase());
      dataSources.push({ id, resourceUri: resourceUri || id });
    }
  }

  // Parse CalculationView nodes
  const nodes: CalcViewNode[] = [];
  const cvEls = findDescendants(scenario, 'calculationview');
  for (let idx = 0; idx < cvEls.length; idx++) {
    const cvEl = cvEls[idx];
    const type = parseNodeType(getAttrCI(cvEl.attrs, 'xsi:type', 'type'));
    const id = cleanNodeRef(getAttrCI(cvEl.attrs, 'id') || `${type}_${idx + 1}`);

    // viewAttributes
    const viewAttributes: string[] = [];
    const seenVa = new Set<string>();
    for (const vaEl of findDescendants(cvEl, 'viewattribute')) {
      const vaId = cleanNodeRef(getAttrCI(vaEl.attrs, 'id') || '');
      if (vaId && !seenVa.has(vaId.toUpperCase())) {
        seenVa.add(vaId.toUpperCase());
        viewAttributes.push(vaId);
      }
    }

    // filter
    const filterEl = findFirstChild(cvEl, 'filter');
    const filterText = filterEl ? filterEl.text.trim() : '';

    // inputs + mappings
    const inputs: CalcNodeInput[] = [];
    for (const inpEl of cvEl.children) {
      if (inpEl.localName.toLowerCase() !== 'input') continue;
      const nodeRef = cleanNodeRef(getAttrCI(inpEl.attrs, 'node') || '');
      if (!nodeRef) continue;
      const mappings: CalcColumnMapping[] = [];
      for (const mapEl of inpEl.children) {
        if (mapEl.localName.toLowerCase() !== 'mapping') continue;
        const source = cleanNodeRef(getAttrCI(mapEl.attrs, 'source') || '');
        const target = cleanNodeRef(getAttrCI(mapEl.attrs, 'target') || '');
        if (source && target) {
          mappings.push({ source, target });
        }
      }
      inputs.push({ node: nodeRef, mappings });
    }

    // Fallback viewAttributes from mapping targets when XML omitted <viewAttributes>
    if (viewAttributes.length === 0) {
      for (const inp of inputs) {
        for (const m of inp.mappings) {
          if (!seenVa.has(m.target.toUpperCase())) {
            seenVa.add(m.target.toUpperCase());
            viewAttributes.push(m.target);
          }
        }
      }
    }

    const node: CalcViewNode = {
      id,
      type,
      inputs,
      viewAttributes,
    };

    if (filterText) {
      node.filter = filterText;
    }

    if (type === 'join') {
      node.joinType = normalizeJoinType(getAttrCI(cvEl.attrs, 'joinType'));
      node.cardinality = parseHanaCardinality(getAttrCI(cvEl.attrs, 'cardinality'));
      const leftMappings = inputs[0]?.mappings ?? [];
      const rightMappings = inputs[1]?.mappings ?? [];
      const joinConditions: CalcJoinCondition[] = [];

      for (const jaEl of findDescendants(cvEl, 'joinattribute')) {
        const joinTarget = cleanNodeRef(getAttrCI(jaEl.attrs, 'name', 'id') || '');
        if (!joinTarget) continue;
        const leftMatch = leftMappings.find(
          (m) => m.target.toUpperCase() === joinTarget.toUpperCase(),
        );
        const rightMatch = rightMappings.find(
          (m) => m.target.toUpperCase() === joinTarget.toUpperCase(),
        );
        joinConditions.push({
          leftColumn: leftMatch ? leftMatch.source : joinTarget,
          rightColumn: rightMatch ? rightMatch.source : joinTarget,
        });
      }
      node.joinConditions = joinConditions;
    }

    nodes.push(node);
  }

  // Parse LogicalModel (Semantics)
  const logicalModelEl = findDescendants(scenario, 'logicalmodel')[0];
  let rootNodeId = logicalModelEl
    ? cleanNodeRef(getAttrCI(logicalModelEl.attrs, 'id') || '')
    : '';
  if (!rootNodeId && nodes.length > 0) {
    rootNodeId = nodes[nodes.length - 1].id;
  }

  const semanticsColumns: CalcSemanticsColumn[] = [];
  const seenSem = new Set<string>();

  if (logicalModelEl) {
    for (const attrEl of findDescendants(logicalModelEl, 'attribute')) {
      const colId = cleanNodeRef(getAttrCI(attrEl.attrs, 'id') || '');
      if (!colId || seenSem.has(colId.toUpperCase())) continue;
      seenSem.add(colId.toUpperCase());

      const kmChild = findFirstChild(attrEl, 'keymapping');
      const sourceColumn = cleanNodeRef(
        (kmChild ? getAttrCI(kmChild.attrs, 'columnName') : undefined) ||
          getAttrCI(attrEl.attrs, 'keyMapping', 'columnName', 'source') ||
          colId,
      );
      const keyRaw = (getAttrCI(attrEl.attrs, 'key') || '').trim().toLowerCase();
      const isKey = keyRaw === 'true' || keyRaw === '1';

      semanticsColumns.push({
        id: colId,
        sourceColumn: sourceColumn || colId,
        kind: 'attribute',
        isKey,
      });
    }

    for (const measEl of findDescendants(logicalModelEl, 'measure')) {
      const colId = cleanNodeRef(getAttrCI(measEl.attrs, 'id') || '');
      if (!colId || seenSem.has(colId.toUpperCase())) continue;
      seenSem.add(colId.toUpperCase());

      const mmChild = findFirstChild(measEl, 'measuremapping');
      const sourceColumn = cleanNodeRef(
        (mmChild ? getAttrCI(mmChild.attrs, 'columnName') : undefined) ||
          getAttrCI(measEl.attrs, 'measureMapping', 'columnName', 'source') ||
          colId,
      );
      const agg = (getAttrCI(measEl.attrs, 'aggregationType') || 'sum').trim().toLowerCase();

      semanticsColumns.push({
        id: colId,
        sourceColumn: sourceColumn || colId,
        kind: 'measure',
        aggregationType: agg || 'sum',
        isKey: false,
      });
    }
  }

  return {
    id: scenarioId,
    dataCategory,
    dimensionType,
    dataSources,
    nodes,
    rootNodeId,
    semanticsColumns,
  };
}

// ---------------------------------------------------------------------------
// 2. Serializer: CalcViewModel -> SAP HANA Cloud `.hdbcalculationview` XML
// ---------------------------------------------------------------------------

export function serializeCalcViewXml(model: CalcViewModel): string {
  const lines: string[] = [];
  const scenarioId = model.id.trim() || 'CALC_VIEW';
  const dimAttr = model.dimensionType ? ` dimensionType="${escapeXml(model.dimensionType)}"` : '';

  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push(
    `<Calculation:scenario xmlns:Calculation="http://www.sap.com/ndb/BiModelCalculation.ecore" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" id="${escapeXml(scenarioId)}" applyPrivilegeType="NONE" dataCategory="${escapeXml(model.dataCategory)}"${dimAttr} schemaVersion="3.0">`,
  );
  lines.push(`  <descriptions defaultDescription="${escapeXml(scenarioId)}"/>`);

  // <dataSources>
  if (model.dataSources.length === 0) {
    lines.push('  <dataSources/>');
  } else {
    lines.push('  <dataSources>');
    for (const ds of model.dataSources) {
      lines.push(`    <DataSource id="${escapeXml(ds.id)}">`);
      lines.push(`      <resourceUri>${escapeXml(ds.resourceUri || ds.id)}</resourceUri>`);
      lines.push('    </DataSource>');
    }
    lines.push('  </dataSources>');
  }

  // <calculationViews>
  if (model.nodes.length === 0) {
    lines.push('  <calculationViews/>');
  } else {
    lines.push('  <calculationViews>');
    for (const node of model.nodes) {
      const xsiType = toXsiNodeType(node.type);
      const joinAttrs =
        node.type === 'join'
          ? ` joinType="${escapeXml(node.joinType || 'inner')}" cardinality="${escapeXml(toHanaCardinality(node.cardinality))}"`
          : '';
      lines.push(`    <calculationView xsi:type="${xsiType}" id="${escapeXml(node.id)}"${joinAttrs}>`);

      // Prepare effective inputs so every join condition has aligned target mappings
      const effectiveInputs: CalcNodeInput[] = node.inputs.map((inp) => ({
        node: cleanNodeRef(inp.node),
        mappings: inp.mappings.map((m) => ({ source: m.source, target: m.target })),
      }));

      const joinAttrNames: string[] = [];
      const seenJoinTargets = new Set<string>();

      if (
        node.type === 'join' &&
        Array.isArray(node.joinConditions) &&
        node.joinConditions.length > 0 &&
        effectiveInputs.length >= 2
      ) {
        const left = effectiveInputs[0];
        const right = effectiveInputs[1];

        for (const jc of node.joinConditions) {
          const leftCol = jc.leftColumn.trim();
          const rightCol = jc.rightColumn.trim();
          if (!leftCol || !rightCol) continue;

          // Choose shared target name for the join attribute
          const existingLeft = left.mappings.find(
            (m) => m.source.toUpperCase() === leftCol.toUpperCase(),
          );
          const joinTarget = existingLeft ? existingLeft.target : leftCol;

          const leftByTarget = left.mappings.find(
            (m) => m.target.toUpperCase() === joinTarget.toUpperCase(),
          );
          if (leftByTarget) {
            leftByTarget.source = leftCol;
          } else {
            left.mappings.unshift({ source: leftCol, target: joinTarget });
          }

          const rightByTarget = right.mappings.find(
            (m) => m.target.toUpperCase() === joinTarget.toUpperCase(),
          );
          if (rightByTarget) {
            rightByTarget.source = rightCol;
          } else {
            right.mappings.unshift({ source: rightCol, target: joinTarget });
          }

          if (!seenJoinTargets.has(joinTarget.toUpperCase())) {
            seenJoinTargets.add(joinTarget.toUpperCase());
            joinAttrNames.push(joinTarget);
          }
        }
      }

      // <viewAttributes>
      const effectiveViewAttrs: string[] = [];
      const seenVa = new Set<string>();
      const pushVa = (name: string) => {
        const clean = name.trim();
        if (clean && !seenVa.has(clean.toUpperCase())) {
          seenVa.add(clean.toUpperCase());
          effectiveViewAttrs.push(clean);
        }
      };
      if (node.viewAttributes.length > 0) {
        for (const va of node.viewAttributes) pushVa(va);
      } else {
        for (const inp of effectiveInputs) {
          for (const m of inp.mappings) pushVa(m.target);
        }
      }

      if (effectiveViewAttrs.length === 0) {
        lines.push('      <viewAttributes/>');
      } else {
        lines.push('      <viewAttributes>');
        for (const va of effectiveViewAttrs) {
          lines.push(`        <viewAttribute id="${escapeXml(va)}"/>`);
        }
        lines.push('      </viewAttributes>');
      }

      if (node.filter && node.filter.trim()) {
        lines.push(`      <filter>${escapeXml(node.filter.trim())}</filter>`);
      }

      for (const inp of effectiveInputs) {
        if (!inp.node) continue;
        if (inp.mappings.length === 0) {
          lines.push(`      <input node="#${escapeXml(inp.node)}"/>`);
        } else {
          lines.push(`      <input node="#${escapeXml(inp.node)}">`);
          for (const m of inp.mappings) {
            lines.push(
              `        <mapping xsi:type="Calculation:AttributeMapping" target="${escapeXml(m.target)}" source="${escapeXml(m.source)}"/>`,
            );
          }
          lines.push('      </input>');
        }
      }

      for (const ja of joinAttrNames) {
        lines.push(`      <joinAttribute name="${escapeXml(ja)}"/>`);
      }

      lines.push('    </calculationView>');
    }
    lines.push('  </calculationViews>');
  }

  // <logicalModel>
  const rootId = model.rootNodeId || model.nodes[model.nodes.length - 1]?.id || '';
  const attrs = model.semanticsColumns.filter((c) => c.kind === 'attribute');
  const measures = model.semanticsColumns.filter((c) => c.kind === 'measure');

  lines.push(`  <logicalModel id="${escapeXml(rootId)}">`);
  let order = 1;
  if (attrs.length === 0) {
    lines.push('    <attributes/>');
  } else {
    lines.push('    <attributes>');
    for (const col of attrs) {
      const keyAttr = col.isKey ? ' key="true"' : '';
      lines.push(`      <attribute id="${escapeXml(col.id)}" order="${order++}"${keyAttr}>`);
      lines.push(
        `        <keyMapping columnObjectName="${escapeXml(rootId)}" columnName="${escapeXml(col.sourceColumn || col.id)}"/>`,
      );
      lines.push('      </attribute>');
    }
    lines.push('    </attributes>');
  }
  lines.push('    <calculatedAttributes/>');

  if (measures.length === 0) {
    lines.push('    <baseMeasures/>');
  } else {
    lines.push('    <baseMeasures>');
    for (const col of measures) {
      const agg = col.aggregationType || 'sum';
      lines.push(
        `      <measure id="${escapeXml(col.id)}" order="${order++}" aggregationType="${escapeXml(agg)}">`,
      );
      lines.push(
        `        <measureMapping columnObjectName="${escapeXml(rootId)}" columnName="${escapeXml(col.sourceColumn || col.id)}"/>`,
      );
      lines.push('      </measure>');
    }
    lines.push('    </baseMeasures>');
  }
  lines.push('    <calculatedMeasures/>');
  lines.push('    <restrictedMeasures/>');
  lines.push('  </logicalModel>');
  lines.push('</Calculation:scenario>');

  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// 3. Workspace Data Source Discovery (.csv + .cds)
// ---------------------------------------------------------------------------

function stripCdsComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ');
}

function findMatchingBrace(src: string, openIdx: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = openIdx; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === '\\') {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return src.length - 1;
}

function splitTopLevelStatements(body: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let braceDepth = 0;
  let parenDepth = 0;
  let quote: string | null = null;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quote) {
      if (ch === '\\') {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === '{') {
      braceDepth++;
    } else if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
    } else if (ch === '(') {
      parenDepth++;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
    } else if (ch === ';' && braceDepth === 0 && parenDepth === 0) {
      parts.push(body.slice(start, i));
      start = i + 1;
    }
  }
  if (start < body.length) {
    parts.push(body.slice(start));
  }
  return parts;
}

function stripLeadingAnnotations(stmt: string): string {
  let s = stmt.trim();
  while (s.startsWith('@')) {
    if (s.startsWith('@(')) {
      let depth = 0;
      let i = 1;
      for (; i < s.length; i++) {
        if (s[i] === '(') depth++;
        else if (s[i] === ')') {
          depth--;
          if (depth === 0) {
            i++;
            break;
          }
        }
      }
      s = s.slice(i).trim();
    } else {
      const m = s.match(/^@[A-Za-z0-9_.$]+(?:\s*:\s*(?:'[^']*'|"[^"]*"|\S+))?\s*/);
      if (!m) break;
      s = s.slice(m[0].length).trim();
    }
  }
  return s;
}

function parseCdsEntityColumns(aspectsRaw: string, body: string): string[] {
  const cols: string[] = [];
  const seen = new Set<string>();
  const addCol = (c: string) => {
    const up = c.trim().toUpperCase();
    if (up && !seen.has(up)) {
      seen.add(up);
      cols.push(up);
    }
  };

  // Resolve aspects: cuid, managed
  const aspects = aspectsRaw
    .split(',')
    .map((a) => a.trim().toLowerCase())
    .filter(Boolean);
  for (const asp of aspects) {
    if (asp === 'cuid' || asp.endsWith('.cuid')) {
      addCol('ID');
    }
    if (asp === 'managed' || asp.endsWith('.managed')) {
      addCol('CREATEDAT');
      addCol('CREATEDBY');
      addCol('MODIFIEDAT');
      addCol('MODIFIEDBY');
    }
  }

  // Parse field declarations
  for (const rawStmt of splitTopLevelStatements(body)) {
    const stmt = stripLeadingAnnotations(rawStmt);
    if (!stmt) continue;
    if (/^(?:action|function|entity|type|aspect|annotate)\b/i.test(stmt)) continue;

    const fieldMatch = stmt.match(
      /^(?:virtual\s+)?(?:key\s+)?(?:localized\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([\s\S]+)$/,
    );
    if (!fieldMatch) continue;

    const fieldName = fieldMatch[1];
    const typeExpr = fieldMatch[2].trim();
    const typeLow = typeExpr.toLowerCase();

    // Compositions do not store a physical column on the parent table
    if (/^composition\b/i.test(typeLow)) continue;

    // Associations
    if (/^association\b/i.test(typeLow)) {
      if (/\bto\s+many\b/i.test(typeLow)) continue;
      // Unmanaged association with explicit `on` condition has no generated FK column
      if (/\bon\b/i.test(typeLow)) continue;
      const up = fieldName.toUpperCase();
      addCol(up.endsWith('_ID') ? up : `${up}_ID`);
      continue;
    }

    // SAP common reuse types: Country -> <FIELD>_CODE, Currency -> <FIELD>_CODE, Language -> <FIELD>_CODE
    const baseType = typeExpr.split(/[\s(]/)[0];
    const baseTypeLast = baseType.split('.').pop() || baseType;
    if (baseTypeLast === 'Country' || baseTypeLast === 'Currency' || baseTypeLast === 'Language') {
      const up = fieldName.toUpperCase();
      addCol(up.endsWith('_CODE') ? up : `${up}_CODE`);
      continue;
    }

    addCol(fieldName);
  }

  return cols;
}

function toHanaTableName(raw: string): string {
  return raw
    .trim()
    .replace(/[.\-/]+/g, '_')
    .replace(/[^A-Za-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .toUpperCase();
}

export function discoverWorkspaceDataSources(
  files: readonly { name: string; content: string }[],
): DiscoveredDataSource[] {
  const byName = new Map<string, DiscoveredDataSource>();

  const upsert = (name: string, columns: string[], source: 'csv' | 'cds') => {
    if (!name) return;
    const existing = byName.get(name);
    if (!existing) {
      byName.set(name, { name, columns: [...columns], source });
      return;
    }
    const seen = new Set(existing.columns.map((c) => c.toUpperCase()));
    for (const c of columns) {
      const up = c.toUpperCase();
      if (!seen.has(up)) {
        seen.add(up);
        existing.columns.push(up);
      }
    }
  };

  // 1. Scan `.csv` files first (exact physical column headers)
  for (const f of files) {
    const low = (f.name || '').toLowerCase();
    if (!low.endsWith('.csv')) continue;
    const base = (f.name || '').replace(/\\/g, '/').split('/').pop() || '';
    const stem = base.replace(/\.csv$/i, '');
    const tableName = toHanaTableName(stem);
    if (!tableName) continue;

    const firstLine = (f.content || '')
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.length > 0);
    if (!firstLine) continue;

    const delim = firstLine.includes(';') && !firstLine.includes(',') ? ';' : ',';
    const cols: string[] = [];
    const seen = new Set<string>();
    for (const cell of firstLine.split(delim)) {
      const col = cell.trim().replace(/^["']|["']$/g, '').trim().toUpperCase();
      if (col && !seen.has(col)) {
        seen.add(col);
        cols.push(col);
      }
    }
    if (cols.length > 0) {
      upsert(tableName, cols, 'csv');
    }
  }

  // 2. Scan `.cds` files for domain entity definitions
  for (const f of files) {
    const low = (f.name || '').toLowerCase();
    if (!low.endsWith('.cds')) continue;
    const cleaned = stripCdsComments(f.content || '');
    const nsMatch = cleaned.match(/\bnamespace\s+([A-Za-z0-9_.]+)\s*;/);
    const ns = nsMatch ? nsMatch[1] : '';

    // Mask out `service ... { ... }` blocks so service projections are not treated as DB tables
    let masked = cleaned;
    const svcRe = /\bservice\s+[A-Za-z0-9_.]+\s*(?:@[^{]*)?\{/g;
    let sm: RegExpExecArray | null;
    while ((sm = svcRe.exec(masked)) !== null) {
      const openBrace = sm.index + sm[0].length - 1;
      const closeBrace = findMatchingBrace(masked, openBrace);
      masked =
        masked.slice(0, sm.index) +
        ' '.repeat(closeBrace - sm.index + 1) +
        masked.slice(closeBrace + 1);
    }

    // Track `context <Name> { ... }` ranges so nested entities get prefixed properly
    const contextRanges: Array<{ start: number; end: number; name: string }> = [];
    const ctxRe = /\bcontext\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/g;
    let cm: RegExpExecArray | null;
    while ((cm = ctxRe.exec(masked)) !== null) {
      const openBrace = cm.index + cm[0].length - 1;
      const closeBrace = findMatchingBrace(masked, openBrace);
      contextRanges.push({ start: openBrace, end: closeBrace, name: cm[1] });
    }

    // Parse each `entity <Name> [: <aspects>] { ... }`
    const entRe = /\bentity\s+([A-Za-z_][A-Za-z0-9_.]*)\s*(?::\s*([^{;]+?))?\s*\{/g;
    let em: RegExpExecArray | null;
    while ((em = entRe.exec(masked)) !== null) {
      const entName = em[1];
      const aspectsRaw = em[2] || '';
      const openBrace = em.index + em[0].length - 1;
      const closeBrace = findMatchingBrace(masked, openBrace);
      const body = masked.slice(openBrace + 1, closeBrace);

      // Skip `entity X as select/projection` (wouldn't match `{` directly, extra guard)
      const enclosingCtxs = contextRanges
        .filter((r) => em!.index > r.start && em!.index < r.end)
        .map((r) => r.name);

      const qualifiedParts = [ns, ...enclosingCtxs, entName].filter(Boolean);
      const tableName = toHanaTableName(qualifiedParts.join('_'));
      const cols = parseCdsEntityColumns(aspectsRaw, body);
      if (tableName && cols.length > 0) {
        upsert(tableName, cols, 'cds');
      }
    }
  }

  return Array.from(byName.values());
}

// ---------------------------------------------------------------------------
// 4. Column Resolution & Output Propagation
// ---------------------------------------------------------------------------

export function getNodeOutputColumns(node: CalcViewNode): string[] {
  if (node.viewAttributes.length > 0) {
    return [...node.viewAttributes];
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const inp of node.inputs) {
    for (const m of inp.mappings) {
      const up = m.target.toUpperCase();
      if (!seen.has(up)) {
        seen.add(up);
        out.push(m.target);
      }
    }
  }
  return out;
}

export function getAvailableColumnsForSource(
  sourceId: string,
  model: CalcViewModel,
  discovered: readonly DiscoveredDataSource[],
): string[] {
  const clean = cleanNodeRef(sourceId);
  if (!clean) return [];

  const cols: string[] = [];
  const seen = new Set<string>();
  const add = (c: string) => {
    const t = c.trim();
    if (t && !seen.has(t.toUpperCase())) {
      seen.add(t.toUpperCase());
      cols.push(t);
    }
  };

  // 1. Upstream CalculationView node?
  const upstreamNode = model.nodes.find((n) => n.id.toUpperCase() === clean.toUpperCase());
  if (upstreamNode) {
    for (const c of getNodeOutputColumns(upstreamNode)) add(c);
    return cols;
  }

  // 2. DataSource -> discovered workspace table
  const ds = model.dataSources.find(
    (d) =>
      d.id.toUpperCase() === clean.toUpperCase() ||
      d.resourceUri.toUpperCase() === clean.toUpperCase(),
  );
  const lookupNames = [ds?.resourceUri, ds?.id, clean].filter((x): x is string => Boolean(x));

  for (const name of lookupNames) {
    const hit = discovered.find((d) => d.name.toUpperCase() === name.toUpperCase());
    if (hit) {
      for (const c of hit.columns) add(c);
    }
  }

  // 3. Also include any source columns already referenced in model mappings/joins for this source
  for (const n of model.nodes) {
    for (let i = 0; i < n.inputs.length; i++) {
      const inp = n.inputs[i];
      if (inp.node.toUpperCase() === clean.toUpperCase()) {
        for (const m of inp.mappings) add(m.source);
        if (n.type === 'join' && n.joinConditions) {
          for (const jc of n.joinConditions) {
            if (i === 0 && jc.leftColumn) add(jc.leftColumn);
            if (i === 1 && jc.rightColumn) add(jc.rightColumn);
          }
        }
      }
    }
  }

  return cols;
}

export function cloneCalcViewModel(model: CalcViewModel): CalcViewModel {
  return {
    id: model.id,
    dataCategory: model.dataCategory,
    dimensionType: model.dimensionType,
    dataSources: model.dataSources.map((d) => ({ ...d })),
    nodes: model.nodes.map((n) => ({
      ...n,
      joinConditions: n.joinConditions ? n.joinConditions.map((jc) => ({ ...jc })) : undefined,
      inputs: n.inputs.map((inp) => ({
        node: inp.node,
        mappings: inp.mappings.map((m) => ({ ...m })),
      })),
      viewAttributes: [...n.viewAttributes],
    })),
    rootNodeId: model.rootNodeId,
    semanticsColumns: model.semanticsColumns.map((c) => ({ ...c })),
  };
}

export function propagateOutputsToSemantics(
  model: CalcViewModel,
  fromNodeId?: string,
): CalcViewModel {
  const next = cloneCalcViewModel(model);
  const nodeById = new Map<string, CalcViewNode>();
  for (const n of next.nodes) {
    nodeById.set(n.id, n);
  }

  // Build downstream adjacency (upstreamId -> downstream nodes)
  const downstream = new Map<string, CalcViewNode[]>();
  for (const n of next.nodes) {
    for (const inp of n.inputs) {
      const list = downstream.get(inp.node) ?? [];
      list.push(n);
      downstream.set(inp.node, list);
    }
  }

  // Propagate downstream from `fromNodeId` through Projection / Aggregation / Union nodes
  if (fromNodeId && nodeById.has(fromNodeId)) {
    const queue: string[] = [fromNodeId];
    const visited = new Set<string>([fromNodeId]);

    while (queue.length > 0) {
      const curId = queue.shift()!;
      const curNode = nodeById.get(curId);
      if (!curNode) continue;
      const curOutputs = getNodeOutputColumns(curNode);
      const curOutputSet = new Set(curOutputs.map((c) => c.toUpperCase()));

      for (const child of downstream.get(curId) ?? []) {
        const matchingInput = child.inputs.find(
          (inp) => inp.node.toUpperCase() === curId.toUpperCase(),
        );
        if (matchingInput) {
          // Prune stale mappings whose source was removed upstream
          if (curOutputSet.size > 0) {
            const removedTargets = new Set<string>();
            matchingInput.mappings = matchingInput.mappings.filter((m) => {
              const keep = curOutputSet.has(m.source.toUpperCase());
              if (!keep) removedTargets.add(m.target.toUpperCase());
              return keep;
            });
            if (removedTargets.size > 0) {
              const stillMapped = new Set<string>();
              for (const otherInp of child.inputs) {
                for (const m of otherInp.mappings) stillMapped.add(m.target.toUpperCase());
              }
              child.viewAttributes = child.viewAttributes.filter(
                (va) => !removedTargets.has(va.toUpperCase()) || stillMapped.has(va.toUpperCase()),
              );
            }
          }

          // Add newly available upstream outputs into downstream Projection/Aggregation/Union nodes
          if (child.type !== 'join') {
            const existingSources = new Set(
              matchingInput.mappings.map((m) => m.source.toUpperCase()),
            );
            const existingVa = new Set(child.viewAttributes.map((v) => v.toUpperCase()));
            for (const col of curOutputs) {
              if (!existingSources.has(col.toUpperCase())) {
                matchingInput.mappings.push({ source: col, target: col });
                existingSources.add(col.toUpperCase());
              }
              if (!existingVa.has(col.toUpperCase())) {
                child.viewAttributes.push(col);
                existingVa.add(col.toUpperCase());
              }
            }
          }
        }

        if (!visited.has(child.id)) {
          visited.add(child.id);
          queue.push(child.id);
        }
      }
    }
  }

  // Sync root node outputs into semanticsColumns
  const rootId = next.rootNodeId || next.nodes[next.nodes.length - 1]?.id || '';
  const rootNode = nodeById.get(rootId);
  if (rootNode) {
    const rootOutputs = getNodeOutputColumns(rootNode);
    const existingBySource = new Map<string, CalcSemanticsColumn>();
    const existingById = new Map<string, CalcSemanticsColumn>();
    for (const sc of next.semanticsColumns) {
      existingBySource.set((sc.sourceColumn || sc.id).toUpperCase(), sc);
      existingById.set(sc.id.toUpperCase(), sc);
    }

    const synced: CalcSemanticsColumn[] = [];
    for (const col of rootOutputs) {
      const prev =
        existingBySource.get(col.toUpperCase()) || existingById.get(col.toUpperCase());
      if (prev) {
        synced.push({ ...prev, sourceColumn: col });
      } else {
        synced.push({
          id: col,
          sourceColumn: col,
          kind: 'attribute',
          isKey: false,
        });
      }
    }
    next.semanticsColumns = synced;
  }

  return next;
}

// ---------------------------------------------------------------------------
// 5. Graph Layout Tiers (bottom-to-top: DataSources -> Nodes -> Semantics)
// ---------------------------------------------------------------------------

export interface CalcGraphEdge {
  fromKey: string;
  toKey: string;
  label?: string;
}

export interface CalcGraphLayout {
  /** Rows ordered top-to-bottom: [Semantics], [...node tiers from root down...], [DataSources] */
  tiers: Array<Array<{ key: string; kind: 'semantics' | 'node' | 'datasource'; id: string }>>;
  edges: CalcGraphEdge[];
}

export function buildCalcGraphLayout(model: CalcViewModel): CalcGraphLayout {
  const dsById = new Map<string, CalcDataSource>();
  for (const ds of model.dataSources) dsById.set(ds.id.toUpperCase(), ds);

  const nodeById = new Map<string, CalcViewNode>();
  for (const n of model.nodes) nodeById.set(n.id.toUpperCase(), n);

  // Compute height above data sources (data source = 0, node = 1 + max(input height))
  const heightMemo = new Map<string, number>();
  const visiting = new Set<string>();
  const getHeight = (nodeId: string): number => {
    const up = nodeId.toUpperCase();
    if (heightMemo.has(up)) return heightMemo.get(up)!;
    const node = nodeById.get(up);
    if (!node) return 0;
    if (visiting.has(up)) return 1;
    visiting.add(up);
    let maxChild = 0;
    for (const inp of node.inputs) {
      const childUp = inp.node.toUpperCase();
      if (nodeById.has(childUp)) {
        maxChild = Math.max(maxChild, getHeight(inp.node));
      }
    }
    visiting.delete(up);
    const h = maxChild + 1;
    heightMemo.set(up, h);
    return h;
  };

  const maxHeight = model.nodes.reduce((acc, n) => Math.max(acc, getHeight(n.id)), 0);

  const tiers: CalcGraphLayout['tiers'] = [];
  // Top tier: Semantics
  tiers.push([{ key: '__semantics__', kind: 'semantics', id: 'Semantics' }]);

  // Middle tiers: highest (closest to Semantics) down to 1 (closest to DataSources)
  for (let h = maxHeight; h >= 1; h--) {
    const row = model.nodes
      .filter((n) => getHeight(n.id) === h)
      .map((n) => ({ key: `node:${n.id}`, kind: 'node' as const, id: n.id }));
    if (row.length > 0) tiers.push(row);
  }

  // Bottom tier: Data Sources
  if (model.dataSources.length > 0) {
    tiers.push(
      model.dataSources.map((ds) => ({
        key: `ds:${ds.id}`,
        kind: 'datasource' as const,
        id: ds.id,
      })),
    );
  }

  // Build directional edges (from bottom input -> upward parent)
  const edges: CalcGraphEdge[] = [];
  const rootId = model.rootNodeId || model.nodes[model.nodes.length - 1]?.id || '';
  if (rootId && nodeById.has(rootId.toUpperCase())) {
    const canonicalRoot = nodeById.get(rootId.toUpperCase())!.id;
    edges.push({ fromKey: `node:${canonicalRoot}`, toKey: '__semantics__' });
  }

  for (const node of model.nodes) {
    for (let i = 0; i < node.inputs.length; i++) {
      const inpRef = node.inputs[i].node.toUpperCase();
      if (nodeById.has(inpRef)) {
        edges.push({
          fromKey: `node:${nodeById.get(inpRef)!.id}`,
          toKey: `node:${node.id}`,
          label: node.type === 'join' ? (i === 0 ? 'L' : 'R') : undefined,
        });
      } else if (dsById.has(inpRef)) {
        edges.push({
          fromKey: `ds:${dsById.get(inpRef)!.id}`,
          toKey: `node:${node.id}`,
          label: node.type === 'join' ? (i === 0 ? 'L' : 'R') : undefined,
        });
      }
    }
  }

  return { tiers, edges };
}
