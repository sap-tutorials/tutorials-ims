import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@ui5/webcomponents-react/Button';
import { Icon } from '@ui5/webcomponents-react/Icon';
import { Tag } from '@ui5/webcomponents-react/Tag';
import '@ui5/webcomponents-icons/dist/add.js';
import '@ui5/webcomponents-icons/dist/combine.js';
import '@ui5/webcomponents-icons/dist/database.js';
import '@ui5/webcomponents-icons/dist/delete.js';
import '@ui5/webcomponents-icons/dist/filter-fields.js';
import '@ui5/webcomponents-icons/dist/group-2.js';
import '@ui5/webcomponents-icons/dist/media-play.js';
import '@ui5/webcomponents-icons/dist/org-chart.js';
import '@ui5/webcomponents-icons/dist/source-code.js';
import '@ui5/webcomponents-icons/dist/sum.js';
import '@ui5/webcomponents-icons/dist/synchronize.js';
import {
  type CalcViewAggregationType,
  type CalcViewCardinality,
  type CalcViewDataCategory,
  type CalcViewDataSource,
  type CalcViewDataSourceColumn,
  type CalcViewDataSourceType,
  type CalcViewDimensionType,
  type CalcViewJoinType,
  type CalcViewModel,
  type CalcViewNode,
  type CalcViewNodeInput,
  type CalcViewNodeType,
  type CanvasNodeKind,
  type DiscoveredDataSource,
  SEMANTICS_NODE_ID,
  addCalcViewNode,
  addDataSourceNode,
  computeCalcViewGraphLayout,
  discoverWorkspaceDataSources,
  getNodeOutputColumns,
  isDescendantNode,
  parseCalcViewXml,
  propagateOutputsToSemantics,
  removeGraphNode,
  resolveRootOutputNodeId,
  serializeCalcViewXml,
} from '../lib/calc-view-model';
import '../styles/calc-view-editor.css';

export interface CalcViewGraphicalEditorProps {
  fileName: string;
  xmlContent: string;
  workspaceFiles: Array<{ name: string; content: string }>;
  onChangeXml: (nextXml: string) => void;
  onRunPreview: () => void;
}

const JOIN_TYPES: Array<{ value: CalcViewJoinType; label: string }> = [
  { value: 'inner', label: 'Inner Join' },
  { value: 'leftOuter', label: 'Left Outer' },
  { value: 'rightOuter', label: 'Right Outer' },
  { value: 'fullOuter', label: 'Full Outer' },
];

const CARDINALITIES: CalcViewCardinality[] = ['1..1', '1..N', 'N..1', 'N..M'];
const AGG_TYPES: CalcViewAggregationType[] = ['sum', 'min', 'max', 'count', 'avg'];

function iconForKind(kind: CanvasNodeKind): string {
  switch (kind) {
    case 'semantics':
      return 'org-chart';
    case 'datasource':
      return 'database';
    case 'join':
      return 'combine';
    case 'projection':
      return 'filter-fields';
    case 'aggregation':
      return 'sum';
    case 'union':
      return 'group-2';
  }
}

function defaultSelectedNode(model: CalcViewModel): string {
  if (model.calculationViews.length > 0) {
    return model.outputNodeId || model.calculationViews[model.calculationViews.length - 1].id;
  }
  return SEMANTICS_NODE_ID;
}

function findSmartJoinPair(
  leftCols: CalcViewDataSourceColumn[],
  rightCols: CalcViewDataSourceColumn[]
): { leftColumn: string; rightColumn: string } {
  const rightByUpper = new Map(rightCols.map((c) => [c.name.toUpperCase(), c.name]));
  // 1. Exact key match (ID <-> ID or shared *_ID)
  for (const lc of leftCols) {
    const up = lc.name.toUpperCase();
    const match = rightByUpper.get(up);
    if (match && (up === 'ID' || up.endsWith('_ID'))) {
      return { leftColumn: lc.name, rightColumn: match };
    }
  }
  // 2. Common CAP header/item pattern: ID <-> INTERACTION_ID / HEADER_ID / *_ID
  const leftId = leftCols.find((c) => c.name.toUpperCase() === 'ID');
  const rightFk = rightCols.find((c) => {
    const up = c.name.toUpperCase();
    return up.endsWith('_ID') && up !== 'ID';
  });
  if (leftId && rightFk) {
    return { leftColumn: leftId.name, rightColumn: rightFk.name };
  }
  // 3. Any shared column name
  for (const lc of leftCols) {
    const match = rightByUpper.get(lc.name.toUpperCase());
    if (match) return { leftColumn: lc.name, rightColumn: match };
  }
  return {
    leftColumn: leftCols[0]?.name ?? 'ID',
    rightColumn: rightCols[0]?.name ?? 'ID',
  };
}

export function CalcViewGraphicalEditor({
  fileName,
  xmlContent,
  workspaceFiles,
  onChangeXml,
  onRunPreview,
}: CalcViewGraphicalEditorProps) {
  const [model, setModel] = useState<CalcViewModel>(() => parseCalcViewXml(xmlContent, fileName));
  const [selectedNodeId, setSelectedNodeId] = useState<string>(() =>
    defaultSelectedNode(parseCalcViewXml(xmlContent, fileName))
  );
  const [joinTab, setJoinTab] = useState<'definition' | 'mapping'>('definition');
  const [showXmlDrawer, setShowXmlDrawer] = useState(false);
  const [showDsPicker, setShowDsPicker] = useState(false);
  const [customDsName, setCustomDsName] = useState('');
  const [attachMenuNodeId, setAttachMenuNodeId] = useState<string | null>(null);
  const [customColName, setCustomColName] = useState('');
  const [copiedXml, setCopiedXml] = useState(false);

  const lastEmittedXmlRef = useRef<string | null>(null);
  const lastFileNameRef = useRef<string>(fileName);

  // Re-parse only when switching files or when external XML changes (e.g. Reset starter)
  useEffect(() => {
    const switchedFile = lastFileNameRef.current !== fileName;
    if (switchedFile || xmlContent !== lastEmittedXmlRef.current) {
      const parsed = parseCalcViewXml(xmlContent, fileName);
      lastFileNameRef.current = fileName;
      lastEmittedXmlRef.current = null;
      setModel(parsed);
      setShowDsPicker(false);
      setAttachMenuNodeId(null);
      setSelectedNodeId((prev) => {
        if (switchedFile) return defaultSelectedNode(parsed);
        const stillExists =
          prev === SEMANTICS_NODE_ID ||
          parsed.dataSources.some((d) => d.id === prev) ||
          parsed.calculationViews.some((n) => n.id === prev);
        return stillExists ? prev : defaultSelectedNode(parsed);
      });
    }
  }, [fileName, xmlContent]);

  const discoveredSources = useMemo<DiscoveredDataSource[]>(
    () => discoverWorkspaceDataSources(workspaceFiles),
    [workspaceFiles]
  );

  const layout = useMemo(
    () => computeCalcViewGraphLayout(model, discoveredSources),
    [model, discoveredSources]
  );

  const generatedXml = useMemo(() => serializeCalcViewXml(model), [model]);

  const commitModel = (nextModel: CalcViewModel) => {
    const cleaned: CalcViewModel = { ...nextModel, parseError: undefined };
    setModel(cleaned);
    const nextXml = serializeCalcViewXml(cleaned);
    lastEmittedXmlRef.current = nextXml;
    onChangeXml(nextXml);
  };

  const updateCalcNode = (nodeId: string, updater: (node: CalcViewNode) => CalcViewNode) => {
    commitModel({
      ...model,
      calculationViews: model.calculationViews.map((n) => (n.id === nodeId ? updater(n) : n)),
    });
  };

  const updateDataSource = (
    dsId: string,
    updater: (ds: CalcViewDataSource) => CalcViewDataSource
  ) => {
    commitModel({
      ...model,
      dataSources: model.dataSources.map((d) => (d.id === dsId ? updater(d) : d)),
    });
  };

  const handleAddDataSource = (uri: string) => {
    const trimmed = uri.trim();
    if (!trimmed) return;
    const { model: nextModel, newNodeId } = addDataSourceNode(model, trimmed, discoveredSources);
    commitModel(nextModel);
    setSelectedNodeId(newNodeId);
    setCustomDsName('');
    setShowDsPicker(false);
  };

  const handleAddNode = (type: CalcViewNodeType) => {
    const { model: nextModel, newNodeId } = addCalcViewNode(model, type, selectedNodeId);
    // For a newly added Join with 2 inputs, auto-seed a smart join condition if columns are known
    let enriched = nextModel;
    if (type === 'join') {
      const added = nextModel.calculationViews.find((n) => n.id === newNodeId);
      if (added && added.inputs.length >= 2 && added.joinConfig) {
        const leftCols = getNodeOutputColumns(nextModel, added.inputs[0].node, discoveredSources);
        const rightCols = getNodeOutputColumns(nextModel, added.inputs[1].node, discoveredSources);
        if (leftCols.length > 0 && rightCols.length > 0) {
          const pair = findSmartJoinPair(leftCols, rightCols);
          enriched = {
            ...nextModel,
            calculationViews: nextModel.calculationViews.map((n) =>
              n.id === newNodeId && n.joinConfig
                ? {
                    ...n,
                    joinConfig: {
                      ...n.joinConfig,
                      conditions: [{ ...pair, operator: '=' }],
                    },
                  }
                : n
            ),
          };
        }
      }
      setJoinTab('definition');
    }
    commitModel(enriched);
    setSelectedNodeId(newNodeId);
    setShowDsPicker(false);
    setAttachMenuNodeId(null);
  };

  const handleDeleteNode = (nodeId: string) => {
    const nextModel = removeGraphNode(model, nodeId);
    commitModel(nextModel);
    if (selectedNodeId === nodeId) {
      setSelectedNodeId(defaultSelectedNode(nextModel));
    }
    if (attachMenuNodeId === nodeId) {
      setAttachMenuNodeId(null);
    }
  };

  const handleQuickAttachSource = (targetNodeId: string, sourceId: string) => {
    updateCalcNode(targetNodeId, (node) => {
      if (node.inputs.some((i) => i.node === sourceId)) return node;
      if (node.type === 'projection' || node.type === 'aggregation') {
        return { ...node, inputs: [{ node: sourceId, mappings: [] }] };
      }
      if (node.type === 'join') {
        if (node.inputs.length < 2) {
          return { ...node, inputs: [...node.inputs, { node: sourceId, mappings: [] }] };
        }
        // Replace right input if already 2 inputs
        return {
          ...node,
          inputs: [node.inputs[0], { node: sourceId, mappings: [] }],
        };
      }
      return { ...node, inputs: [...node.inputs, { node: sourceId, mappings: [] }] };
    });
    setAttachMenuNodeId(null);
    setSelectedNodeId(targetNodeId);
  };

  const handlePropagateToSemantics = (fromNodeId?: string) => {
    const nextModel = propagateOutputsToSemantics(model, fromNodeId, discoveredSources);
    commitModel(nextModel);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'F9' || ((e.ctrlKey || e.metaKey) && e.key === 'Enter')) {
      e.preventDefault();
      onRunPreview();
    }
  };

  const handleCopyXml = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(generatedXml).then(() => {
        setCopiedXml(true);
        setTimeout(() => setCopiedXml(false), 1800);
      });
    }
  };

  const selectedDs = model.dataSources.find((d) => d.id === selectedNodeId);
  const selectedCv = model.calculationViews.find((n) => n.id === selectedNodeId);
  const isSemanticsSelected = selectedNodeId === SEMANTICS_NODE_ID || (!selectedDs && !selectedCv);

  const allAttachableSourcesFor = (targetNodeId: string): string[] => {
    const ids = [
      ...model.dataSources.map((d) => d.id),
      ...model.calculationViews.map((n) => n.id),
    ];
    return ids.filter((id) => id !== targetNodeId && !isDescendantNode(model, id, targetNodeId));
  };

  // Helper to toggle a column mapping on a CalcView node (Join / Projection / Aggregation / Union)
  const toggleColumnMapping = (
    node: CalcViewNode,
    inputIdx: number,
    sourceColName: string,
    checked: boolean
  ) => {
    const inp = node.inputs[inputIdx];
    if (!inp) return;

    updateCalcNode(node.id, (cur) => {
      const nextInputs: CalcViewNodeInput[] = cur.inputs.map((item, idx) => ({
        node: item.node,
        mappings:
          idx === inputIdx
            ? checked
              ? item.mappings.some(
                  (m) => m.type === 'attribute' && m.source.toUpperCase() === sourceColName.toUpperCase()
                )
                ? item.mappings
                : [
                    ...item.mappings,
                    {
                      type: 'attribute',
                      source: sourceColName,
                      target: uniqueTargetAlias(cur, sourceColName, item.node),
                    },
                  ]
              : item.mappings.filter(
                  (m) => !(m.type === 'attribute' && m.source.toUpperCase() === sourceColName.toUpperCase())
                )
            : item.mappings.map((m) => ({ ...m })),
      }));

      // Rebuild outputColumns consistently from all input mappings while preserving metadata
      const prevMeta = new Map(cur.outputColumns.map((c) => [c.id.toUpperCase(), c]));
      const nextOutputs = [];
      const seenTargets = new Set<string>();
      for (const nextInp of nextInputs) {
        for (const m of nextInp.mappings) {
          if (!m.target) continue;
          const tKey = m.target.toUpperCase();
          if (seenTargets.has(tKey)) continue;
          seenTargets.add(tKey);
          const prev = prevMeta.get(tKey);
          nextOutputs.push({
            id: m.target,
            sourceColumn: m.type === 'attribute' ? m.source : m.target,
            sourceNode: nextInp.node,
            dataType: prev?.dataType,
            aggregationType: prev?.aggregationType,
            label: prev?.label,
          });
        }
      }

      return {
        ...cur,
        inputs: nextInputs,
        outputColumns: nextOutputs,
      };
    });
  };

  const selectAllInputColumns = (
    node: CalcViewNode,
    inputIdx: number,
    cols: CalcViewDataSourceColumn[]
  ) => {
    const inp = node.inputs[inputIdx];
    if (!inp || cols.length === 0) return;

    updateCalcNode(node.id, (cur) => {
      const usedTargets = new Set(
        cur.inputs
          .filter((_item, idx) => idx !== inputIdx)
          .flatMap((item) => item.mappings.map((m) => m.target.toUpperCase()))
      );
      const existingBySource = new Map(
        (cur.inputs[inputIdx]?.mappings ?? []).map((m) => [m.source.toUpperCase(), m])
      );

      const nextMappings = cols.map((col) => {
        const prev = existingBySource.get(col.name.toUpperCase());
        if (prev) {
          usedTargets.add(prev.target.toUpperCase());
          return { ...prev };
        }
        let target = col.name;
        if (usedTargets.has(target.toUpperCase())) {
          const candidate = `${inp.node.split('_').pop() || 'SRC'}_${col.name}`;
          target = usedTargets.has(candidate.toUpperCase()) ? `${col.name}_${inputIdx + 1}` : candidate;
        }
        usedTargets.add(target.toUpperCase());
        return {
          type: 'attribute' as const,
          source: col.name,
          target,
        };
      });

      const nextInputs = cur.inputs.map((item, idx) =>
        idx === inputIdx ? { node: item.node, mappings: nextMappings } : item
      );

      const prevMeta = new Map(cur.outputColumns.map((c) => [c.id.toUpperCase(), c]));
      const nextOutputs = [];
      const seen = new Set<string>();
      for (const ni of nextInputs) {
        for (const m of ni.mappings) {
          const k = m.target.toUpperCase();
          if (seen.has(k)) continue;
          seen.add(k);
          const prev = prevMeta.get(k);
          nextOutputs.push({
            id: m.target,
            sourceColumn: m.source,
            sourceNode: ni.node,
            dataType: prev?.dataType,
            aggregationType: prev?.aggregationType,
            label: prev?.label,
          });
        }
      }

      return { ...cur, inputs: nextInputs, outputColumns: nextOutputs };
    });
  };

  const renameMappedTarget = (
    node: CalcViewNode,
    inputIdx: number,
    sourceColName: string,
    nextAlias: string
  ) => {
    const cleanAlias = nextAlias.replace(/\s+/g, '_');
    if (!cleanAlias) return;
    updateCalcNode(node.id, (cur) => {
      let oldTarget = sourceColName;
      const nextInputs = cur.inputs.map((item, idx) => {
        if (idx !== inputIdx) return item;
        return {
          ...item,
          mappings: item.mappings.map((m) => {
            if (m.type === 'attribute' && m.source.toUpperCase() === sourceColName.toUpperCase()) {
              oldTarget = m.target;
              return { ...m, target: cleanAlias };
            }
            return m;
          }),
        };
      });
      const nextOutputs = cur.outputColumns.map((c) =>
        c.id === oldTarget ? { ...c, id: cleanAlias } : c
      );
      return { ...cur, inputs: nextInputs, outputColumns: nextOutputs };
    });
  };

  const setOutputColumnAggregation = (
    node: CalcViewNode,
    colId: string,
    agg: CalcViewAggregationType | ''
  ) => {
    updateCalcNode(node.id, (cur) => ({
      ...cur,
      outputColumns: cur.outputColumns.map((c) =>
        c.id === colId ? { ...c, aggregationType: agg || undefined } : c
      ),
    }));
  };

  return (
    <div
      className="cv-editor"
      tabIndex={0}
      onKeyDown={handleKeyDown}
      data-testid="calc-view-graphical-editor"
    >
      {/* ─── Top Modeling Toolbar ─── */}
      <div className="cv-toolbar" role="toolbar" aria-label="Calculation View Modeling Toolbar">
        <div className="cv-toolbar-group">
          <input
            type="text"
            className="cv-scenario-id-input"
            aria-label="Calculation View Scenario ID"
            title="Calculation View Scenario ID"
            value={model.id}
            onChange={(e) => commitModel({ ...model, id: e.target.value })}
            data-testid="cv-scenario-id"
          />

          <select
            className="cv-select-compact"
            aria-label="Data Category"
            title="Data Category (DIMENSION or CUBE)"
            value={model.dataCategory === 'DIMENSION' ? 'DIMENSION' : 'CUBE'}
            onChange={(e) => {
              const cat = e.target.value as CalcViewDataCategory;
              commitModel({
                ...model,
                dataCategory: cat,
                dimensionType: cat === 'DIMENSION' ? model.dimensionType ?? 'STANDARD' : undefined,
              });
            }}
            data-testid="cv-data-category"
          >
            <option value="CUBE">CUBE</option>
            <option value="DIMENSION">DIMENSION</option>
          </select>

          <div className="cv-toolbar-divider" />

          <Button
            design="Default"
            icon="database"
            tooltip="Add a table or view Data Source from workspace"
            onClick={() => {
              setShowDsPicker((v) => !v);
              setAttachMenuNodeId(null);
            }}
            data-testid="cv-btn-add-datasource"
          >
            + Data Source
          </Button>

          {showDsPicker && (
            <div className="cv-popover" data-testid="cv-datasource-picker">
              <div className="cv-popover-title">
                <span>Workspace Tables ({discoveredSources.length})</span>
                <button
                  type="button"
                  className="cv-node-icon-btn"
                  aria-label="Close Data Source Picker"
                  onClick={() => setShowDsPicker(false)}
                >
                  ×
                </button>
              </div>
              {discoveredSources.length > 0 ? (
                <div className="cv-popover-list">
                  {discoveredSources.map((ds) => (
                    <button
                      key={ds.id}
                      type="button"
                      className="cv-popover-item"
                      onClick={() => handleAddDataSource(ds.resourceUri)}
                    >
                      <span className="cv-popover-item-name">{ds.id}</span>
                      <span className="cv-popover-item-meta">{ds.columns.length} cols</span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="cv-empty-note">
                  No .cds or .csv tables found in workspace yet. Enter a table name below.
                </div>
              )}
              <div className="cv-popover-custom">
                <input
                  type="text"
                  className="cv-input mono"
                  placeholder="APP_INTERACTIONS_HEADERS"
                  value={customDsName}
                  onChange={(e) => setCustomDsName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleAddDataSource(customDsName);
                    if (e.key === 'Escape') setShowDsPicker(false);
                  }}
                />
                <Button
                  design="Emphasized"
                  onClick={() => handleAddDataSource(customDsName)}
                >
                  Add
                </Button>
              </div>
            </div>
          )}

          <Button
            design="Default"
            icon="combine"
            tooltip="Add a Join View node"
            onClick={() => handleAddNode('join')}
            data-testid="cv-btn-add-join"
          >
            + Join
          </Button>
          <Button
            design="Default"
            icon="filter-fields"
            tooltip="Add a Projection View node"
            onClick={() => handleAddNode('projection')}
            data-testid="cv-btn-add-projection"
          >
            + Projection
          </Button>
          <Button
            design="Default"
            icon="sum"
            tooltip="Add an Aggregation View node"
            onClick={() => handleAddNode('aggregation')}
            data-testid="cv-btn-add-aggregation"
          >
            + Aggregation
          </Button>
        </div>

        <div className="cv-toolbar-group">
          <Button
            design="Transparent"
            icon="source-code"
            tooltip="Inspect generated .hdbcalculationview XML (Read-Only)"
            onClick={() => setShowXmlDrawer((v) => !v)}
            data-testid="cv-btn-inspect-xml"
          >
            {showXmlDrawer ? 'Hide XML' : 'Inspect XML (Read-Only)'}
          </Button>
          <Button
            design="Emphasized"
            icon="media-play"
            tooltip="Execute workspace & preview Calculation View data (F9)"
            onClick={onRunPreview}
            data-testid="cv-btn-run-preview"
          >
            Run / Preview Data (F9)
          </Button>
        </div>
      </div>

      {model.parseError && (
        <div className="cv-warning-banner" role="status">
          <span>{model.parseError}</span>
          <Tag design="Critical" hideStateIcon>
            Recovered
          </Tag>
        </div>
      )}

      {/* ─── Main Split Body: Bottom-to-Top Canvas + Right Properties Panel ─── */}
      <div className="cv-body">
        <div
          className="cv-canvas-wrap"
          onClick={() => {
            setShowDsPicker(false);
            setAttachMenuNodeId(null);
          }}
          data-testid="cv-graph-canvas"
        >
          <div className="cv-canvas-hint">
            Data Flow: Bottom → Top (Data Sources → Join → Projection / Aggregation → Semantics)
          </div>

          <div
            className="cv-stage"
            style={{ width: layout.width, height: layout.height }}
          >
            {/* SVG Data-Flow Connectors */}
            <svg
              className="cv-edges-svg"
              width={layout.width}
              height={layout.height}
              viewBox={`0 0 ${layout.width} ${layout.height}`}
              aria-hidden="true"
            >
              <defs>
                <marker
                  id="cv-arrow"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6.5"
                  markerHeight="6.5"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 9 5 L 0 9 z" fill="var(--cv-edge-stroke)" />
                </marker>
                <marker
                  id="cv-arrow-active"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="7"
                  markerHeight="7"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 9 5 L 0 9 z" fill="var(--cv-edge-active)" />
                </marker>
              </defs>

              {layout.edges.map((edge) => {
                const isActive =
                  edge.fromId === selectedNodeId || edge.toId === selectedNodeId;
                return (
                  <g key={edge.id}>
                    <path
                      d={edge.path}
                      className={`cv-edge-path${isActive ? ' active' : ''}`}
                      markerEnd={isActive ? 'url(#cv-arrow-active)' : 'url(#cv-arrow)'}
                    />
                  </g>
                );
              })}
            </svg>

            {/* Interactive Node Cards */}
            {layout.nodes.map((node) => {
              const isSelected = node.id === selectedNodeId;
              const isCalcNode = node.kind !== 'semantics' && node.kind !== 'datasource';
              const attachOptions = isCalcNode ? allAttachableSourcesFor(node.id) : [];

              return (
                <div
                  key={node.id}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  className={`cv-node kind-${node.kind}${isSelected ? ' selected' : ''}`}
                  style={{
                    left: node.x,
                    top: node.y,
                    width: node.width,
                    height: node.height,
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedNodeId(node.id);
                    setShowDsPicker(false);
                    if (attachMenuNodeId !== node.id) {
                      setAttachMenuNodeId(null);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedNodeId(node.id);
                    }
                  }}
                  data-testid={`cv-node-${node.id}`}
                >
                  <div className="cv-node-head">
                    <div className="cv-node-title-wrap">
                      <Icon name={iconForKind(node.kind)} className="cv-node-icon" />
                      <span className="cv-node-title" title={node.label}>
                        {node.label}
                      </span>
                    </div>

                    <div className="cv-node-actions">
                      {isCalcNode && (
                        <button
                          type="button"
                          className="cv-node-icon-btn"
                          title={`Attach input source to ${node.label}`}
                          aria-label={`Attach input source to ${node.label}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setAttachMenuNodeId((cur) => (cur === node.id ? null : node.id));
                          }}
                        >
                          +
                        </button>
                      )}
                      {node.kind !== 'semantics' && (
                        <button
                          type="button"
                          className="cv-node-icon-btn danger"
                          title={`Delete ${node.label}`}
                          aria-label={`Delete ${node.label}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteNode(node.id);
                          }}
                        >
                          ×
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="cv-node-foot">
                    <span className="cv-node-sub" title={node.subtitle}>
                      {node.subtitle}
                    </span>
                    <div className="cv-node-badges">
                      {node.badge && <span className="cv-pill">{node.badge}</span>}
                      <span className="cv-pill-muted">{node.columnSummary}</span>
                    </div>
                  </div>

                  {attachMenuNodeId === node.id && (
                    <div
                      className="cv-attach-menu"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="cv-attach-menu-label">Attach Input Source</div>
                      {attachOptions.length > 0 ? (
                        attachOptions.map((srcId) => (
                          <button
                            key={srcId}
                            type="button"
                            className="cv-attach-option"
                            onClick={() => handleQuickAttachSource(node.id, srcId)}
                          >
                            + {srcId}
                          </button>
                        ))
                      ) : (
                        <div className="cv-empty-note">Add a Data Source first.</div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* ─── Right-Side Context-Sensitive Properties Panel ─── */}
        <aside
          className="cv-props-panel"
          aria-label="Node Properties"
          data-testid="cv-properties-panel"
        >
          {isSemanticsSelected && (
            <SemanticsProperties
              model={model}
              onUpdateModel={commitModel}
              onSyncFromRoot={() => handlePropagateToSemantics()}
            />
          )}

          {selectedDs && (
            <DataSourceProperties
              dataSource={selectedDs}
              discoveredSources={discoveredSources}
              columns={getNodeOutputColumns(model, selectedDs.id, discoveredSources)}
              onUpdate={(updater) => updateDataSource(selectedDs.id, updater)}
            />
          )}

          {selectedCv && selectedCv.type === 'join' && (
            <JoinNodeProperties
              model={model}
              node={selectedCv}
              activeTab={joinTab}
              onTabChange={setJoinTab}
              discoveredSources={discoveredSources}
              attachableSources={allAttachableSourcesFor(selectedCv.id)}
              onUpdateNode={(updater) => updateCalcNode(selectedCv.id, updater)}
              onToggleMapping={(inputIdx, colName, checked) =>
                toggleColumnMapping(selectedCv, inputIdx, colName, checked)
              }
              onSelectAll={(inputIdx, cols) => selectAllInputColumns(selectedCv, inputIdx, cols)}
              onRenameAlias={(inputIdx, srcCol, alias) =>
                renameMappedTarget(selectedCv, inputIdx, srcCol, alias)
              }
              onPropagate={() => handlePropagateToSemantics(selectedCv.id)}
              customColName={customColName}
              onCustomColNameChange={setCustomColName}
            />
          )}

          {selectedCv && selectedCv.type !== 'join' && (
            <TransformNodeProperties
              model={model}
              node={selectedCv}
              discoveredSources={discoveredSources}
              attachableSources={allAttachableSourcesFor(selectedCv.id)}
              onUpdateNode={(updater) => updateCalcNode(selectedCv.id, updater)}
              onToggleMapping={(inputIdx, colName, checked) =>
                toggleColumnMapping(selectedCv, inputIdx, colName, checked)
              }
              onSelectAll={(inputIdx, cols) => selectAllInputColumns(selectedCv, inputIdx, cols)}
              onRenameAlias={(inputIdx, srcCol, alias) =>
                renameMappedTarget(selectedCv, inputIdx, srcCol, alias)
              }
              onSetAggregation={(colId, agg) => setOutputColumnAggregation(selectedCv, colId, agg)}
              onPropagate={() => handlePropagateToSemantics(selectedCv.id)}
              customColName={customColName}
              onCustomColNameChange={setCustomColName}
            />
          )}
        </aside>
      </div>

      {/* ─── Subtle Read-Only Generated XML Drawer (Collapsed by Default) ─── */}
      {showXmlDrawer && (
        <div className="cv-xml-drawer" data-testid="cv-readonly-xml-drawer">
          <div className="cv-xml-drawer-head">
            <span>Generated SAP HANA Cloud HDI XML (Read-Only)</span>
            <div className="cv-toolbar-group">
              <Tag design="Neutral" hideStateIcon>
                Read-Only
              </Tag>
              <Button design="Transparent" onClick={handleCopyXml}>
                {copiedXml ? 'Copied!' : 'Copy XML'}
              </Button>
              <Button design="Transparent" onClick={() => setShowXmlDrawer(false)}>
                Close
              </Button>
            </div>
          </div>
          <pre className="cv-xml-pre" aria-readonly="true">
            {generatedXml}
          </pre>
        </div>
      )}
    </div>
  );
}

/* ─── Helpers ─────────────────────────────────────────────────────────────── */

function uniqueTargetAlias(node: CalcViewNode, colName: string, sourceNodeId: string): string {
  const used = new Set(
    node.inputs.flatMap((inp) => inp.mappings.map((m) => m.target.toUpperCase()))
  );
  if (!used.has(colName.toUpperCase())) return colName;
  const suffix = sourceNodeId.split('_').pop() || 'SRC';
  const candidate = `${suffix}_${colName}`;
  if (!used.has(candidate.toUpperCase())) return candidate;
  let i = 2;
  while (used.has(`${colName}_${i}`.toUpperCase())) i++;
  return `${colName}_${i}`;
}

/* ─── Sub-Panel: Semantics Properties ─────────────────────────────────────── */

function SemanticsProperties({
  model,
  onUpdateModel,
  onSyncFromRoot,
}: {
  model: CalcViewModel;
  onUpdateModel: (next: CalcViewModel) => void;
  onSyncFromRoot: () => void;
}) {
  const candidateRoots = [
    ...model.calculationViews.map((n) => n.id),
    ...model.dataSources.map((d) => d.id),
  ];
  const activeRoot = resolveRootOutputNodeId(model);

  const combinedRows = [
    ...model.logicalModel.attributes.map((a) => ({
      kind: 'attribute' as const,
      id: a.id,
      sourceColumn: a.sourceColumn,
      isKey: Boolean(a.isKey),
      aggregationType: 'sum' as CalcViewAggregationType,
    })),
    ...model.logicalModel.measures.map((m) => ({
      kind: 'measure' as const,
      id: m.id,
      sourceColumn: m.sourceColumn,
      isKey: false,
      aggregationType: m.aggregationType,
    })),
  ];

  const switchColumnKind = (colId: string, nextKind: 'attribute' | 'measure') => {
    const existingAttr = model.logicalModel.attributes.find((a) => a.id === colId);
    const existingMeas = model.logicalModel.measures.find((m) => m.id === colId);
    if (nextKind === 'measure' && existingAttr) {
      onUpdateModel({
        ...model,
        dataCategory: model.dataCategory === 'DIMENSION' ? 'CUBE' : model.dataCategory,
        logicalModel: {
          attributes: model.logicalModel.attributes.filter((a) => a.id !== colId),
          measures: [
            ...model.logicalModel.measures,
            {
              id: existingAttr.id,
              sourceColumn: existingAttr.sourceColumn,
              aggregationType: 'sum',
              label: existingAttr.label,
            },
          ],
        },
      });
    } else if (nextKind === 'attribute' && existingMeas) {
      onUpdateModel({
        ...model,
        logicalModel: {
          attributes: [
            ...model.logicalModel.attributes,
            {
              id: existingMeas.id,
              sourceColumn: existingMeas.sourceColumn,
              isKey: false,
              label: existingMeas.label,
            },
          ],
          measures: model.logicalModel.measures.filter((m) => m.id !== colId),
        },
      });
    }
  };

  const toggleKeyFlag = (colId: string, isKey: boolean) => {
    onUpdateModel({
      ...model,
      logicalModel: {
        ...model.logicalModel,
        attributes: model.logicalModel.attributes.map((a) =>
          a.id === colId ? { ...a, isKey } : a
        ),
      },
    });
  };

  const changeMeasureAgg = (colId: string, aggregationType: CalcViewAggregationType) => {
    onUpdateModel({
      ...model,
      logicalModel: {
        ...model.logicalModel,
        measures: model.logicalModel.measures.map((m) =>
          m.id === colId ? { ...m, aggregationType } : m
        ),
      },
    });
  };

  const removeSemanticColumn = (colId: string) => {
    onUpdateModel({
      ...model,
      logicalModel: {
        attributes: model.logicalModel.attributes.filter((a) => a.id !== colId),
        measures: model.logicalModel.measures.filter((m) => m.id !== colId),
      },
    });
  };

  return (
    <>
      <div className="cv-props-header">
        <div className="cv-props-title">
          <Icon name="org-chart" />
          <span>Semantics</span>
        </div>
        <Tag design="Information" hideStateIcon>
          {model.dataCategory}
        </Tag>
      </div>

      <div className="cv-props-body">
        <div className="cv-section">
          <div className="cv-section-header">
            <span>View Properties</span>
          </div>

          <div className="cv-field">
            <label className="cv-field-label" htmlFor="cv-sem-id">
              Scenario ID
            </label>
            <input
              id="cv-sem-id"
              type="text"
              className="cv-input mono"
              value={model.id}
              onChange={(e) => onUpdateModel({ ...model, id: e.target.value })}
            />
          </div>

          <div className="cv-field">
            <label className="cv-field-label" htmlFor="cv-sem-desc">
              Description
            </label>
            <input
              id="cv-sem-desc"
              type="text"
              className="cv-input"
              value={model.description}
              onChange={(e) => onUpdateModel({ ...model, description: e.target.value })}
            />
          </div>

          <div className="cv-field-grid">
            <div className="cv-field">
              <label className="cv-field-label" htmlFor="cv-sem-cat">
                Data Category
              </label>
              <select
                id="cv-sem-cat"
                className="cv-select"
                value={model.dataCategory === 'DIMENSION' ? 'DIMENSION' : 'CUBE'}
                onChange={(e) => {
                  const cat = e.target.value as CalcViewDataCategory;
                  onUpdateModel({
                    ...model,
                    dataCategory: cat,
                    dimensionType:
                      cat === 'DIMENSION' ? model.dimensionType ?? 'STANDARD' : undefined,
                  });
                }}
              >
                <option value="CUBE">CUBE</option>
                <option value="DIMENSION">DIMENSION</option>
              </select>
            </div>

            {model.dataCategory === 'DIMENSION' ? (
              <div className="cv-field">
                <label className="cv-field-label" htmlFor="cv-sem-dimtype">
                  Dimension Type
                </label>
                <select
                  id="cv-sem-dimtype"
                  className="cv-select"
                  value={model.dimensionType ?? 'STANDARD'}
                  onChange={(e) =>
                    onUpdateModel({
                      ...model,
                      dimensionType: e.target.value as CalcViewDimensionType,
                    })
                  }
                >
                  <option value="STANDARD">STANDARD</option>
                  <option value="TIME">TIME</option>
                  <option value="GEOGRAPHY">GEOGRAPHY</option>
                </select>
              </div>
            ) : (
              <div className="cv-field">
                <label className="cv-field-label" htmlFor="cv-sem-root">
                  Root Node
                </label>
                <select
                  id="cv-sem-root"
                  className="cv-select mono"
                  value={activeRoot}
                  onChange={(e) => onUpdateModel({ ...model, outputNodeId: e.target.value })}
                >
                  {candidateRoots.length === 0 && <option value="">(none)</option>}
                  {candidateRoots.map((rid) => (
                    <option key={rid} value={rid}>
                      {rid}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {model.dataCategory === 'DIMENSION' && (
            <div className="cv-field">
              <label className="cv-field-label" htmlFor="cv-sem-root-dim">
                Root Node
              </label>
              <select
                id="cv-sem-root-dim"
                className="cv-select mono"
                value={activeRoot}
                onChange={(e) => onUpdateModel({ ...model, outputNodeId: e.target.value })}
              >
                {candidateRoots.length === 0 && <option value="">(none)</option>}
                {candidateRoots.map((rid) => (
                  <option key={rid} value={rid}>
                    {rid}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        <div className="cv-section">
          <div className="cv-section-header">
            <span>Output Columns ({combinedRows.length})</span>
            <Button
              design="Transparent"
              icon="synchronize"
              onClick={onSyncFromRoot}
              tooltip="Sync output attributes & measures from the root node"
              data-testid="cv-btn-sync-from-root"
            >
              Sync from Root
            </Button>
          </div>

          {combinedRows.length === 0 ? (
            <div className="cv-empty-note">
              No semantic output columns yet. Map columns on a node and click Sync from Root.
            </div>
          ) : (
            combinedRows.map((row) => (
              <div key={row.id} className="cv-sem-row">
                <div className="cv-sem-row-top">
                  <span className="cv-sem-row-name" title={row.id}>
                    {row.id}
                  </span>
                  <button
                    type="button"
                    className="cv-node-icon-btn danger"
                    aria-label={`Remove ${row.id}`}
                    onClick={() => removeSemanticColumn(row.id)}
                  >
                    ×
                  </button>
                </div>
                <div className="cv-sem-row-controls">
                  <div className="cv-kind-toggle" role="group" aria-label={`Kind for ${row.id}`}>
                    <button
                      type="button"
                      className={`cv-kind-btn${row.kind === 'attribute' ? ' active' : ''}`}
                      onClick={() => switchColumnKind(row.id, 'attribute')}
                    >
                      Attribute
                    </button>
                    <button
                      type="button"
                      className={`cv-kind-btn${row.kind === 'measure' ? ' active' : ''}`}
                      onClick={() => switchColumnKind(row.id, 'measure')}
                    >
                      Measure
                    </button>
                  </div>

                  {row.kind === 'attribute' ? (
                    <label className="cv-key-label">
                      <input
                        type="checkbox"
                        checked={row.isKey}
                        onChange={(e) => toggleKeyFlag(row.id, e.target.checked)}
                      />
                      Key
                    </label>
                  ) : (
                    <select
                      className="cv-select-compact"
                      aria-label={`Aggregation for ${row.id}`}
                      value={row.aggregationType}
                      onChange={(e) =>
                        changeMeasureAgg(row.id, e.target.value as CalcViewAggregationType)
                      }
                    >
                      {AGG_TYPES.map((a) => (
                        <option key={a} value={a}>
                          {a.toUpperCase()}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </>
  );
}

/* ─── Sub-Panel: Data Source Properties ───────────────────────────────────── */

function DataSourceProperties({
  dataSource,
  discoveredSources,
  columns,
  onUpdate,
}: {
  dataSource: CalcViewDataSource;
  discoveredSources: DiscoveredDataSource[];
  columns: CalcViewDataSourceColumn[];
  onUpdate: (updater: (ds: CalcViewDataSource) => CalcViewDataSource) => void;
}) {
  const matchedDisc = discoveredSources.find(
    (d) =>
      d.id.toUpperCase() === dataSource.resourceUri.toUpperCase() ||
      d.id.toUpperCase() === dataSource.id.toUpperCase()
  );

  return (
    <>
      <div className="cv-props-header">
        <div className="cv-props-title">
          <Icon name="database" />
          <span>{dataSource.id}</span>
        </div>
        <Tag design="Positive" hideStateIcon>
          Data Source
        </Tag>
      </div>

      <div className="cv-props-body">
        <div className="cv-section">
          <div className="cv-section-header">
            <span>Resource Binding</span>
          </div>

          <div className="cv-field">
            <label className="cv-field-label" htmlFor="cv-ds-uri">
              Resource URI
            </label>
            <input
              id="cv-ds-uri"
              type="text"
              className="cv-input mono"
              value={dataSource.resourceUri}
              onChange={(e) =>
                onUpdate((cur) => ({ ...cur, resourceUri: e.target.value }))
              }
            />
          </div>

          {discoveredSources.length > 0 && (
            <div className="cv-field">
              <label className="cv-field-label" htmlFor="cv-ds-pick">
                Bind to Workspace Table
              </label>
              <select
                id="cv-ds-pick"
                className="cv-select mono"
                value={matchedDisc?.resourceUri ?? ''}
                onChange={(e) => {
                  const chosen = discoveredSources.find((d) => d.resourceUri === e.target.value);
                  if (!chosen) return;
                  onUpdate((cur) => ({
                    ...cur,
                    resourceUri: chosen.resourceUri,
                    columns: chosen.columns.map((c) => ({ ...c })),
                  }));
                }}
              >
                <option value="">-- Select discovered table --</option>
                {discoveredSources.map((d) => (
                  <option key={d.id} value={d.resourceUri}>
                    {d.id} ({d.columns.length} cols)
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="cv-field">
            <label className="cv-field-label" htmlFor="cv-ds-type">
              Source Type
            </label>
            <select
              id="cv-ds-type"
              className="cv-select"
              value={dataSource.type}
              onChange={(e) =>
                onUpdate((cur) => ({
                  ...cur,
                  type: e.target.value as CalcViewDataSourceType,
                }))
              }
            >
              <option value="table">Database Table</option>
              <option value="view">Database View</option>
              <option value="calculationView">Calculation View</option>
            </select>
          </div>
        </div>

        <div className="cv-section">
          <div className="cv-section-header">
            <span>Discovered Columns ({columns.length})</span>
            {matchedDisc && (
              <span title={matchedDisc.sourceFiles.join(', ')}>
                {matchedDisc.sourceFiles[0]?.split('/').pop()}
              </span>
            )}
          </div>

          {columns.length === 0 ? (
            <div className="cv-empty-note">
              No columns discovered for &ldquo;{dataSource.resourceUri}&rdquo;. Add a matching
              .cds entity or .csv seed file in your workspace.
            </div>
          ) : (
            <div className="cv-ds-col-list">
              {columns.map((col) => (
                <div key={col.name} className="cv-ds-col-item">
                  <span>
                    {col.isKey ? '🔑 ' : ''}
                    {col.name}
                  </span>
                  {col.dataType && <span className="cv-pill-muted">{col.dataType}</span>}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

/* ─── Sub-Panel: Join Node Properties ─────────────────────────────────────── */

function JoinNodeProperties({
  model,
  node,
  activeTab,
  onTabChange,
  discoveredSources,
  attachableSources,
  onUpdateNode,
  onToggleMapping,
  onSelectAll,
  onRenameAlias,
  onPropagate,
  customColName,
  onCustomColNameChange,
}: {
  model: CalcViewModel;
  node: CalcViewNode;
  activeTab: 'definition' | 'mapping';
  onTabChange: (tab: 'definition' | 'mapping') => void;
  discoveredSources: DiscoveredDataSource[];
  attachableSources: string[];
  onUpdateNode: (updater: (n: CalcViewNode) => CalcViewNode) => void;
  onToggleMapping: (inputIdx: number, colName: string, checked: boolean) => void;
  onSelectAll: (inputIdx: number, cols: CalcViewDataSourceColumn[]) => void;
  onRenameAlias: (inputIdx: number, srcCol: string, alias: string) => void;
  onPropagate: () => void;
  customColName: string;
  onCustomColNameChange: (v: string) => void;
}) {
  const joinConfig = node.joinConfig ?? {
    joinType: 'inner' as CalcViewJoinType,
    cardinality: '1..N' as CalcViewCardinality,
    conditions: [],
  };

  const leftInputId = node.inputs[0]?.node ?? '';
  const rightInputId = node.inputs[1]?.node ?? '';

  const leftCols = useMemo(
    () => (leftInputId ? getNodeOutputColumns(model, leftInputId, discoveredSources) : []),
    [model, leftInputId, discoveredSources]
  );
  const rightCols = useMemo(
    () => (rightInputId ? getNodeOutputColumns(model, rightInputId, discoveredSources) : []),
    [model, rightInputId, discoveredSources]
  );

  const setInputAt = (slot: 0 | 1, nextSourceId: string) => {
    onUpdateNode((cur) => {
      const nextInputs: CalcViewNodeInput[] = [...cur.inputs];
      if (!nextSourceId) {
        if (slot === 1 && nextInputs.length > 1) {
          nextInputs.splice(1, 1);
        } else if (slot === 0 && nextInputs.length > 0) {
          nextInputs.splice(0, 1);
        }
      } else {
        while (nextInputs.length <= slot) {
          nextInputs.push({ node: '', mappings: [] });
        }
        nextInputs[slot] = { node: nextSourceId, mappings: [] };
      }
      const cleanInputs = nextInputs.filter((i) => i.node.length > 0);
      return {
        ...cur,
        inputs: cleanInputs,
        outputColumns: cur.outputColumns.filter((c) =>
          cleanInputs.some((i) => i.node === c.sourceNode)
        ),
      };
    });
  };

  const addCondition = () => {
    const pair = findSmartJoinPair(leftCols, rightCols);
    onUpdateNode((cur) => {
      const jc = cur.joinConfig ?? {
        joinType: 'inner' as CalcViewJoinType,
        cardinality: '1..N' as CalcViewCardinality,
        conditions: [],
      };
      return {
        ...cur,
        joinConfig: {
          ...jc,
          conditions: [...jc.conditions, { ...pair, operator: '=' }],
        },
      };
    });
  };

  const updateCondition = (
    idx: number,
    patch: Partial<{ leftColumn: string; rightColumn: string }>
  ) => {
    onUpdateNode((cur) => {
      const jc = cur.joinConfig ?? joinConfig;
      return {
        ...cur,
        joinConfig: {
          ...jc,
          conditions: jc.conditions.map((c, i) => (i === idx ? { ...c, ...patch } : c)),
        },
      };
    });
  };

  const removeCondition = (idx: number) => {
    onUpdateNode((cur) => {
      const jc = cur.joinConfig ?? joinConfig;
      return {
        ...cur,
        joinConfig: {
          ...jc,
          conditions: jc.conditions.filter((_c, i) => i !== idx),
        },
      };
    });
  };

  return (
    <>
      <div className="cv-props-header">
        <div className="cv-props-title">
          <Icon name="combine" />
          <span>{node.id}</span>
        </div>
        <Tag design="Information" hideStateIcon>
          {joinConfig.joinType} · {joinConfig.cardinality}
        </Tag>
      </div>

      <div className="cv-props-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'definition'}
          className={`cv-props-tab${activeTab === 'definition' ? ' active' : ''}`}
          onClick={() => onTabChange('definition')}
          data-testid="cv-tab-join-def"
        >
          Join Definition
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'mapping'}
          className={`cv-props-tab${activeTab === 'mapping' ? ' active' : ''}`}
          onClick={() => onTabChange('mapping')}
          data-testid="cv-tab-join-mapping"
        >
          Mapping ({node.outputColumns.length})
        </button>
      </div>

      <div className="cv-props-body">
        {activeTab === 'definition' ? (
          <>
            <div className="cv-section">
              <div className="cv-section-header">
                <span>Join Inputs</span>
              </div>
              <div className="cv-field">
                <label className="cv-field-label" htmlFor="cv-join-left">
                  Left Input (L)
                </label>
                <select
                  id="cv-join-left"
                  className="cv-select mono"
                  value={leftInputId}
                  onChange={(e) => setInputAt(0, e.target.value)}
                >
                  <option value="">-- Select Left Source --</option>
                  {attachableSources.map((src) => (
                    <option key={src} value={src}>
                      {src}
                    </option>
                  ))}
                </select>
              </div>
              <div className="cv-field">
                <label className="cv-field-label" htmlFor="cv-join-right">
                  Right Input (R)
                </label>
                <select
                  id="cv-join-right"
                  className="cv-select mono"
                  value={rightInputId}
                  onChange={(e) => setInputAt(1, e.target.value)}
                >
                  <option value="">-- Select Right Source --</option>
                  {attachableSources.map((src) => (
                    <option key={src} value={src}>
                      {src}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="cv-field-grid">
              <div className="cv-field">
                <label className="cv-field-label" htmlFor="cv-join-type">
                  Join Type
                </label>
                <select
                  id="cv-join-type"
                  className="cv-select"
                  value={joinConfig.joinType}
                  onChange={(e) =>
                    onUpdateNode((cur) => ({
                      ...cur,
                      joinConfig: {
                        ...(cur.joinConfig ?? joinConfig),
                        joinType: e.target.value as CalcViewJoinType,
                      },
                    }))
                  }
                  data-testid="cv-select-join-type"
                >
                  {JOIN_TYPES.map((jt) => (
                    <option key={jt.value} value={jt.value}>
                      {jt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="cv-field">
                <label className="cv-field-label" htmlFor="cv-join-card">
                  Cardinality
                </label>
                <select
                  id="cv-join-card"
                  className="cv-select mono"
                  value={joinConfig.cardinality}
                  onChange={(e) =>
                    onUpdateNode((cur) => ({
                      ...cur,
                      joinConfig: {
                        ...(cur.joinConfig ?? joinConfig),
                        cardinality: e.target.value as CalcViewCardinality,
                      },
                    }))
                  }
                  data-testid="cv-select-cardinality"
                >
                  {CARDINALITIES.map((card) => (
                    <option key={card} value={card}>
                      {card}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="cv-section">
              <div className="cv-section-header">
                <span>Join Conditions ({joinConfig.conditions.length})</span>
                <button
                  type="button"
                  className="cv-link-btn"
                  onClick={addCondition}
                  data-testid="cv-btn-add-condition"
                >
                  + Add Condition
                </button>
              </div>

              {joinConfig.conditions.length === 0 ? (
                <div className="cv-empty-note">
                  No join condition defined yet. Click &ldquo;+ Add Condition&rdquo; to link Left
                  and Right key columns.
                </div>
              ) : (
                joinConfig.conditions.map((cond, idx) => {
                  const leftChoices = mergeChoices(leftCols, cond.leftColumn);
                  const rightChoices = mergeChoices(rightCols, cond.rightColumn);
                  return (
                    <div key={`${idx}-${cond.leftColumn}-${cond.rightColumn}`} className="cv-cond-row">
                      <select
                        className="cv-select mono"
                        aria-label={`Left join column ${idx + 1}`}
                        value={cond.leftColumn}
                        onChange={(e) => updateCondition(idx, { leftColumn: e.target.value })}
                      >
                        {leftChoices.map((col) => (
                          <option key={col} value={col}>
                            {col}
                          </option>
                        ))}
                      </select>
                      <span className="cv-cond-op">=</span>
                      <select
                        className="cv-select mono"
                        aria-label={`Right join column ${idx + 1}`}
                        value={cond.rightColumn}
                        onChange={(e) => updateCondition(idx, { rightColumn: e.target.value })}
                      >
                        {rightChoices.map((col) => (
                          <option key={col} value={col}>
                            {col}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="cv-node-icon-btn danger"
                        aria-label="Remove join condition"
                        onClick={() => removeCondition(idx)}
                      >
                        ×
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </>
        ) : (
          <div className="cv-section">
            <div className="cv-section-header">
              <span>Output Column Mapping</span>
              <Button
                design="Transparent"
                icon="synchronize"
                onClick={onPropagate}
                tooltip="Propagate mapped columns to Semantics"
                data-testid="cv-btn-propagate-semantics"
              >
                Propagate to Semantics
              </Button>
            </div>

            {node.inputs.length === 0 ? (
              <div className="cv-empty-note">
                Attach Left and Right inputs in the Join Definition tab first.
              </div>
            ) : (
              node.inputs.map((inp, inputIdx) => {
                const cols = inputIdx === 0 ? leftCols : rightCols;
                return (
                  <InputMappingGroup
                    key={`${inp.node}-${inputIdx}`}
                    title={`${inputIdx === 0 ? 'Left' : 'Right'}: ${inp.node}`}
                    input={inp}
                    availableColumns={cols}
                    showAggregation={false}
                    outputColumns={node.outputColumns}
                    onToggle={(colName, checked) => onToggleMapping(inputIdx, colName, checked)}
                    onSelectAll={() => onSelectAll(inputIdx, cols)}
                    onRenameAlias={(srcCol, alias) => onRenameAlias(inputIdx, srcCol, alias)}
                    onSetAggregation={() => {}}
                    customColName={customColName}
                    onCustomColNameChange={onCustomColNameChange}
                  />
                );
              })
            )}
          </div>
        )}
      </div>
    </>
  );
}

/* ─── Sub-Panel: Projection / Aggregation / Union Properties ──────────────── */

function TransformNodeProperties({
  model,
  node,
  discoveredSources,
  attachableSources,
  onUpdateNode,
  onToggleMapping,
  onSelectAll,
  onRenameAlias,
  onSetAggregation,
  onPropagate,
  customColName,
  onCustomColNameChange,
}: {
  model: CalcViewModel;
  node: CalcViewNode;
  discoveredSources: DiscoveredDataSource[];
  attachableSources: string[];
  onUpdateNode: (updater: (n: CalcViewNode) => CalcViewNode) => void;
  onToggleMapping: (inputIdx: number, colName: string, checked: boolean) => void;
  onSelectAll: (inputIdx: number, cols: CalcViewDataSourceColumn[]) => void;
  onRenameAlias: (inputIdx: number, srcCol: string, alias: string) => void;
  onSetAggregation: (colId: string, agg: CalcViewAggregationType | '') => void;
  onPropagate: () => void;
  customColName: string;
  onCustomColNameChange: (v: string) => void;
}) {
  const typeTitle =
    node.type === 'aggregation'
      ? 'Aggregation'
      : node.type === 'union'
      ? 'Union'
      : 'Projection';

  const singleInputId = node.inputs[0]?.node ?? '';

  return (
    <>
      <div className="cv-props-header">
        <div className="cv-props-title">
          <Icon name={iconForKind(node.type)} />
          <span>{node.id}</span>
        </div>
        <Tag design="Neutral" hideStateIcon>
          {typeTitle}
        </Tag>
      </div>

      <div className="cv-props-body">
        {node.type !== 'union' ? (
          <div className="cv-field">
            <label className="cv-field-label" htmlFor="cv-trans-input">
              Input Node
            </label>
            <select
              id="cv-trans-input"
              className="cv-select mono"
              value={singleInputId}
              onChange={(e) => {
                const src = e.target.value;
                onUpdateNode((cur) => ({
                  ...cur,
                  inputs: src ? [{ node: src, mappings: [] }] : [],
                  outputColumns: [],
                }));
              }}
            >
              <option value="">-- Select Input Source --</option>
              {attachableSources.map((src) => (
                <option key={src} value={src}>
                  {src}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <div className="cv-section">
            <div className="cv-section-header">
              <span>Union Inputs ({node.inputs.length})</span>
            </div>
            <select
              className="cv-select mono"
              value=""
              onChange={(e) => {
                const src = e.target.value;
                if (!src) return;
                onUpdateNode((cur) =>
                  cur.inputs.some((i) => i.node === src)
                    ? cur
                    : { ...cur, inputs: [...cur.inputs, { node: src, mappings: [] }] }
                );
              }}
            >
              <option value="">+ Add Union Input...</option>
              {attachableSources
                .filter((src) => !node.inputs.some((i) => i.node === src))
                .map((src) => (
                  <option key={src} value={src}>
                    {src}
                  </option>
                ))}
            </select>
          </div>
        )}

        <div className="cv-section">
          <div className="cv-section-header">
            <span>Mapping ({node.outputColumns.length})</span>
            <Button
              design="Transparent"
              icon="synchronize"
              onClick={onPropagate}
              tooltip="Propagate mapped columns to Semantics"
              data-testid="cv-btn-propagate-semantics"
            >
              Propagate to Semantics
            </Button>
          </div>

          {node.inputs.length === 0 ? (
            <div className="cv-empty-note">Select an Input Node above to map columns.</div>
          ) : (
            node.inputs.map((inp, idx) => {
              const cols = getNodeOutputColumns(model, inp.node, discoveredSources);
              return (
                <InputMappingGroup
                  key={`${inp.node}-${idx}`}
                  title={inp.node}
                  input={inp}
                  availableColumns={cols}
                  showAggregation={node.type === 'aggregation'}
                  outputColumns={node.outputColumns}
                  onToggle={(colName, checked) => onToggleMapping(idx, colName, checked)}
                  onSelectAll={() => onSelectAll(idx, cols)}
                  onRenameAlias={(srcCol, alias) => onRenameAlias(idx, srcCol, alias)}
                  onSetAggregation={onSetAggregation}
                  customColName={customColName}
                  onCustomColNameChange={onCustomColNameChange}
                />
              );
            })
          )}
        </div>

        <div className="cv-field">
          <label className="cv-field-label" htmlFor="cv-trans-filter">
            Filter Expression (SQL)
          </label>
          <input
            id="cv-trans-filter"
            type="text"
            className="cv-input mono"
            placeholder={`e.g. "COUNTRY" = 'DE'`}
            value={node.filterExpression ?? ''}
            onChange={(e) =>
              onUpdateNode((cur) => ({
                ...cur,
                filterExpression: e.target.value || undefined,
              }))
            }
            data-testid="cv-input-filter"
          />
        </div>
      </div>
    </>
  );
}

/* ─── Shared Mapping Checklist Group ──────────────────────────────────────── */

function InputMappingGroup({
  title,
  input,
  availableColumns,
  showAggregation,
  outputColumns,
  onToggle,
  onSelectAll,
  onRenameAlias,
  onSetAggregation,
  customColName,
  onCustomColNameChange,
}: {
  title: string;
  input: CalcViewNodeInput;
  availableColumns: CalcViewDataSourceColumn[];
  showAggregation: boolean;
  outputColumns: CalcViewNode['outputColumns'];
  onToggle: (colName: string, checked: boolean) => void;
  onSelectAll: () => void;
  onRenameAlias: (srcCol: string, alias: string) => void;
  onSetAggregation: (colId: string, agg: CalcViewAggregationType | '') => void;
  customColName: string;
  onCustomColNameChange: (v: string) => void;
}) {
  // Include any already-mapped source columns even if not discovered
  const mergedCols = useMemo(() => {
    const out: CalcViewDataSourceColumn[] = [...availableColumns];
    const seen = new Set(out.map((c) => c.name.toUpperCase()));
    for (const m of input.mappings) {
      if (m.type === 'attribute' && m.source && !seen.has(m.source.toUpperCase())) {
        seen.add(m.source.toUpperCase());
        out.push({ name: m.source });
      }
    }
    return out;
  }, [availableColumns, input.mappings]);

  return (
    <div className="cv-mapping-group">
      <div className="cv-mapping-group-title">
        <span>{title}</span>
        {mergedCols.length > 0 && (
          <button type="button" className="cv-link-btn" onClick={onSelectAll}>
            Select All
          </button>
        )}
      </div>

      {mergedCols.length === 0 ? (
        <div className="cv-popover-custom">
          <input
            type="text"
            className="cv-input mono"
            placeholder="Column name (e.g. PARTNER)"
            value={customColName}
            onChange={(e) => onCustomColNameChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && customColName.trim()) {
                onToggle(customColName.trim().toUpperCase(), true);
                onCustomColNameChange('');
              }
            }}
          />
          <Button
            design="Default"
            onClick={() => {
              if (!customColName.trim()) return;
              onToggle(customColName.trim().toUpperCase(), true);
              onCustomColNameChange('');
            }}
          >
            Map
          </Button>
        </div>
      ) : (
        mergedCols.map((col) => {
          const mapping = input.mappings.find(
            (m) => m.type === 'attribute' && m.source.toUpperCase() === col.name.toUpperCase()
          );
          const isMapped = Boolean(mapping);
          const outCol = mapping
            ? outputColumns.find((o) => o.id === mapping.target)
            : undefined;

          return (
            <div key={col.name} className="cv-mapping-row">
              <label className="cv-mapping-check">
                <input
                  type="checkbox"
                  checked={isMapped}
                  onChange={(e) => onToggle(col.name, e.target.checked)}
                />
                <span className="cv-mapping-col-name" title={col.name}>
                  {col.name}
                </span>
              </label>

              {isMapped && mapping && (
                <>
                  <input
                    type="text"
                    className="cv-alias-input"
                    aria-label={`Alias for ${col.name}`}
                    title="Output alias"
                    value={mapping.target}
                    onChange={(e) => onRenameAlias(col.name, e.target.value)}
                  />
                  {showAggregation && (
                    <select
                      className="cv-select-compact"
                      aria-label={`Aggregation for ${mapping.target}`}
                      value={outCol?.aggregationType ?? ''}
                      onChange={(e) =>
                        onSetAggregation(
                          mapping.target,
                          e.target.value as CalcViewAggregationType | ''
                        )
                      }
                    >
                      <option value="">Group</option>
                      {AGG_TYPES.map((a) => (
                        <option key={a} value={a}>
                          {a.toUpperCase()}
                        </option>
                      ))}
                    </select>
                  )}
                </>
              )}
            </div>
          );
        })
      )}
    </div>
  );
}

function mergeChoices(cols: CalcViewDataSourceColumn[], current: string): string[] {
  const list = cols.map((c) => c.name);
  if (current && !list.some((c) => c.toUpperCase() === current.toUpperCase())) {
    return [current, ...list];
  }
  return list.length > 0 ? list : [current || 'ID'];
}
