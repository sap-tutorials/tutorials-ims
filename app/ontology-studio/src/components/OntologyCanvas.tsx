import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  Controls,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  applyNodeChanges,
  useReactFlow,
  type Connection,
  type NodeChange,
  type OnNodeDrag,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Button } from '@ui5/webcomponents-react/Button';
import { Tag } from '@ui5/webcomponents-react/Tag';
import searchIcon from '@ui5/webcomponents-icons/dist/search.js';
import refreshIcon from '@ui5/webcomponents-icons/dist/refresh.js';
import fullScreenIcon from '@ui5/webcomponents-icons/dist/full-screen.js';
import pushpinOnIcon from '@ui5/webcomponents-icons/dist/pushpin-on.js';
import pushpinOffIcon from '@ui5/webcomponents-icons/dist/pushpin-off.js';
import saveIcon from '@ui5/webcomponents-icons/dist/save.js';
import addIcon from '@ui5/webcomponents-icons/dist/add.js';
import resetIcon from '@ui5/webcomponents-icons/dist/reset.js';
import pictureIcon from '@ui5/webcomponents-icons/dist/picture.js';
import connectedIcon from '@ui5/webcomponents-icons/dist/connected.js';
import treeIcon from '@ui5/webcomponents-icons/dist/tree.js';
import { useOntologyStore } from '../store/useOntologyStore';
import { useHorizonTheme } from '../lib/theme';
import {
  estimateNodeDimensions,
  hasFiniteCoordinates,
  placeNewClassesNearNeighbors,
  projectOntologyToGraph,
  resolveActiveDiagram,
  type OntologyClassNode,
} from '../lib/graph-projection';
import { resolvePinnedCollisions } from '../lib/d3-force-layout';
import { ontologyLayoutClient, type LayoutAlgorithm } from '../lib/layout-client';
import { exportOntologyCanvasImage, type CanvasExportFormat } from '../lib/canvas-export';
import { findSubjectLine } from '../editor/turtle-language';
import OntologyClassCard from './canvas/OntologyClassCard';
import WebVowlMarkers from './canvas/WebVowlMarkers';
import WebVowlEdgeComponent from './canvas/WebVowlEdge';
import CreateClassDialog from './canvas/CreateClassDialog';
import CreateEdgeDialog from './canvas/CreateEdgeDialog';
import SearchFocusModal from './canvas/SearchFocusModal';

const NODE_TYPES = {
  ontologyClass: OntologyClassCard,
};

const EDGE_TYPES = {
  webvowl: WebVowlEdgeComponent,
};

export interface OntologyCanvasExportHandle {
  exportImage: (format: CanvasExportFormat) => Promise<void>;
}

export interface OntologyCanvasProps {
  onRegisterExportHandle?: (handle: OntologyCanvasExportHandle | null) => void;
}

/**
 * Preserve React Flow v12 runtime measurement & drag fields (`measured`, `width`,
 * `height`, `dragging`) across semantic/layout projection updates so handle bounds
 * and card dimensions are never dropped (#3473 PR 3).
 */
export function mergeProjectedNodes(
  prev: OntologyClassNode[],
  next: OntologyClassNode[]
): OntologyClassNode[] {
  const prevById = new Map(prev.map((n) => [n.id, n]));
  return next.map((node) => {
    const existing = prevById.get(node.id);
    if (!existing) return node;
    return {
      ...node,
      ...(existing.measured !== undefined ? { measured: existing.measured } : {}),
      ...(existing.width !== undefined ? { width: existing.width } : {}),
      ...(existing.height !== undefined ? { height: existing.height } : {}),
      ...(existing.dragging !== undefined ? { dragging: existing.dragging } : {}),
    };
  });
}

function OntologyCanvasInner({ onRegisterExportHandle }: OntologyCanvasProps) {
  const { isDark } = useHorizonTheme();
  const reactFlow = useReactFlow<OntologyClassNode>();

  const quadStore = useOntologyStore((s) => s.quadStore);
  const classes = useOntologyStore((s) => s.classes);
  const objectProperties = useOntologyStore((s) => s.objectProperties);
  const prefixes = useOntologyStore((s) => s.prefixes);
  const layoutMap = useOntologyStore((s) => s.layoutMap);
  const diagnostics = useOntologyStore((s) => s.diagnostics);
  const diagrams = useOntologyStore((s) => s.diagrams);
  const activeLensKey = useOntologyStore((s) => s.activeLensKey);
  const activeSlug = useOntologyStore((s) => s.activeSlug);
  const revisionNumber = useOntologyStore((s) => s.revisionNumber);
  const expandedIris = useOntologyStore((s) => s.expandedIris);
  const selectedIri = useOntologyStore((s) => s.selectedIri);
  const layoutAlgorithm = useOntologyStore((s) => s.layoutAlgorithm);
  const layoutDirty = useOntologyStore((s) => s.layoutDirty);
  const isSavingLayout = useOntologyStore((s) => s.isSavingLayout);
  const mode = useOntologyStore((s) => s.mode);
  const parseError = useOntologyStore((s) => s.parseError);
  const focusIriRequest = useOntologyStore((s) => s.focusIriRequest);

  const selectLens = useOntologyStore((s) => s.selectLens);
  const setSelectedIri = useOntologyStore((s) => s.setSelectedIri);
  const setLayoutAlgorithm = useOntologyStore((s) => s.setLayoutAlgorithm);
  const batchUpdateLayout = useOntologyStore((s) => s.batchUpdateLayout);
  const toggleNodePin = useOntologyStore((s) => s.toggleNodePin);
  const expandNeighbors = useOntologyStore((s) => s.expandNeighbors);
  const expandSubclasses = useOntologyStore((s) => s.expandSubclasses);
  const resetLensFilter = useOntologyStore((s) => s.resetLensFilter);
  const saveDiagramLayout = useOntologyStore((s) => s.saveDiagramLayout);
  const requestRevealLine = useOntologyStore((s) => s.requestRevealLine);

  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const autoLayoutKeyRef = useRef<string | null>(null);
  const pendingFocusRef = useRef<{ iri: string; nonce: number } | null>(null);
  const layoutRunSeqRef = useRef(0);

  const [isLayingOut, setIsLayingOut] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [createClassPos, setCreateClassPos] = useState<{ x: number; y: number } | null>(null);
  const [createClassOpen, setCreateClassOpen] = useState(false);
  const [pendingEdge, setPendingEdge] = useState<{ source: string; target: string } | null>(null);

  const activeDiagram = useMemo(
    () => resolveActiveDiagram(diagrams, activeLensKey),
    [diagrams, activeLensKey]
  );

  const projected = useMemo(
    () =>
      projectOntologyToGraph({
        quadStore,
        classes,
        objectProperties,
        prefixes,
        layoutMap,
        diagnostics,
        activeDiagram,
        expandedIris,
        selectedIri,
      }),
    [
      quadStore,
      classes,
      objectProperties,
      prefixes,
      layoutMap,
      diagnostics,
      activeDiagram,
      expandedIris,
      selectedIri,
    ]
  );

  // Local node state keeps 60fps drag smooth while preserving xyflow v12 measured bounds
  const [rfNodes, setRfNodes] = useState<OntologyClassNode[]>(projected.nodes);

  useEffect(() => {
    setRfNodes((prev) => mergeProjectedNodes(prev, projected.nodes));
  }, [projected.nodes]);

  const handleNodesChange = useCallback((changes: NodeChange<OntologyClassNode>[]) => {
    setRfNodes((prev) => applyNodeChanges(changes, prev));
  }, []);

  // Multi-node drag updates layoutMap ONLY — never mutates quadStore or triggers Monaco sync!
  const handleNodeDragStop: OnNodeDrag<OntologyClassNode> = useCallback(
    (_event, node, nodes) => {
      const movedNodes = Array.isArray(nodes) && nodes.length > 0 ? nodes : [node];
      const currentMap = useOntologyStore.getState().layoutMap;
      const updates: Record<
        string,
        { x: number; y: number; pinned?: boolean; collapsed?: boolean; showInherited?: boolean }
      > = {};
      for (const moved of movedNodes) {
        const existing = currentMap[moved.id];
        updates[moved.id] = {
          ...existing,
          x: Math.round(moved.position.x),
          y: Math.round(moved.position.y),
          pinned: true,
        };
      }
      batchUpdateLayout(updates);
    },
    [batchUpdateLayout]
  );

  const handleNodeClick = useCallback(
    (_event: React.MouseEvent, node: OntologyClassNode) => {
      setSelectedIri(node.id);
    },
    [setSelectedIri]
  );

  const runLayout = useCallback(
    async (algorithm: LayoutAlgorithm, opts?: { markDirty?: boolean; fitAfter?: boolean }) => {
      const state = useOntologyStore.getState();
      const diag = resolveActiveDiagram(state.diagrams, state.activeLensKey);
      const graph = projectOntologyToGraph({
        quadStore: state.quadStore,
        classes: state.classes,
        objectProperties: state.objectProperties,
        prefixes: state.prefixes,
        layoutMap: state.layoutMap,
        diagnostics: state.diagnostics,
        activeDiagram: diag,
        expandedIris: state.expandedIris,
        selectedIri: state.selectedIri,
      });
      if (graph.nodes.length === 0) return;

      const seq = ++layoutRunSeqRef.current;
      setIsLayingOut(true);
      try {
        const nodeInputs = graph.nodes.map((n) => {
          const entry = state.layoutMap[n.id];
          const dims = estimateNodeDimensions(
            n.data.classInfo,
            entry,
            n.data.inheritedProperties.length
          );
          return {
            id: n.id,
            width: dims.width,
            height: dims.height,
            x: entry?.x ?? n.position.x,
            y: entry?.y ?? n.position.y,
            pinned: Boolean(entry?.pinned),
          };
        });
        const edgeInputs = graph.edges.map((e) => ({
          id: e.id,
          source: e.source,
          target: e.target,
          edgeKind: e.data?.edgeKind,
        }));

        const positions = await ontologyLayoutClient.computeLayout({
          algorithm,
          nodes: nodeInputs,
          edges: edgeInputs,
        });

        if (seq !== layoutRunSeqRef.current) return;

        const latestMap = useOntologyStore.getState().layoutMap;
        const updates: Record<string, { x: number; y: number; pinned?: boolean; collapsed?: boolean; showInherited?: boolean }> = {};
        for (const [iri, pos] of Object.entries(positions)) {
          const existing = latestMap[iri];
          updates[iri] = {
            ...existing,
            x: pos.x,
            y: pos.y,
          };
        }
        batchUpdateLayout(updates, { markDirty: opts?.markDirty ?? true });

        if (opts?.fitAfter !== false) {
          window.requestAnimationFrame(() => {
            void reactFlow.fitView({ padding: 0.14, duration: 280 });
          });
        }
      } finally {
        if (seq === layoutRunSeqRef.current) {
          setIsLayingOut(false);
        }
      }
    },
    [batchUpdateLayout, reactFlow]
  );

  // Run automatic layout for completely unpositioned lenses, or place partial
  // unpositioned nodes cleanly without overlapping already-positioned cards.
  useEffect(() => {
    if (projected.nodes.length === 0 || projected.unpositionedIris.length === 0) return;

    if (projected.needsInitialLayout) {
      const key = `full::${activeSlug}::${activeLensKey}::${projected.nodes.length}`;
      if (autoLayoutKeyRef.current === key) return;
      autoLayoutKeyRef.current = key;
      void runLayout(layoutAlgorithm, { markDirty: false, fitAfter: true });
      return;
    }

    // Partial layout: some visible classes already have saved positions and a subset
    // lacks coordinates (e.g. newly added classes or lens with partial positionsJson).
    const partialKey = `partial::${activeSlug}::${activeLensKey}::${projected.unpositionedIris.join(',')}`;
    if (autoLayoutKeyRef.current === partialKey) return;
    autoLayoutKeyRef.current = partialKey;

    const state = useOntologyStore.getState();
    const visibleClasses = projected.nodes.map((n) => n.data.classInfo);
    const { layoutMap: placedMap } = placeNewClassesNearNeighbors(
      state.layoutMap,
      visibleClasses,
      state.objectProperties
    );

    // Treat already-positioned nodes as pinned obstacles so newly placed nodes never overlap them
    const rawPositions: Record<string, { x: number; y: number }> = {};
    const collisionInputs = projected.nodes.map((n) => {
      const entry = placedMap[n.id];
      const wasPositioned = hasFiniteCoordinates(state.layoutMap[n.id]);
      const dims = estimateNodeDimensions(
        n.data.classInfo,
        entry,
        n.data.inheritedProperties.length
      );
      const px = hasFiniteCoordinates(entry) ? entry.x : n.position.x;
      const py = hasFiniteCoordinates(entry) ? entry.y : n.position.y;
      rawPositions[n.id] = { x: px, y: py };
      return {
        id: n.id,
        width: dims.width,
        height: dims.height,
        x: px,
        y: py,
        pinned: wasPositioned,
      };
    });

    const resolved = resolvePinnedCollisions(rawPositions, collisionInputs);
    const updates: Record<
      string,
      { x: number; y: number; pinned?: boolean; collapsed?: boolean; showInherited?: boolean }
    > = {};
    for (const iri of projected.unpositionedIris) {
      if (resolved[iri]) {
        updates[iri] = {
          ...state.layoutMap[iri],
          x: resolved[iri].x,
          y: resolved[iri].y,
        };
      }
    }
    if (Object.keys(updates).length > 0) {
      batchUpdateLayout(updates, { markDirty: false });
    }
  }, [
    projected.needsInitialLayout,
    projected.unpositionedIris,
    projected.nodes,
    activeSlug,
    activeLensKey,
    layoutAlgorithm,
    runLayout,
    batchUpdateLayout,
  ]);

  // Deterministic focus-after-reveal without setTimeout race (#3473 PR 3):
  // queue the focus request and resolve as soon as the target node appears in rfNodes.
  useEffect(() => {
    if (focusIriRequest) {
      pendingFocusRef.current = focusIriRequest;
    }
  }, [focusIriRequest]);

  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    const { iri } = pending;

    const targetNode = reactFlow.getNode(iri) || rfNodes.find((n) => n.id === iri);
    if (targetNode) {
      pendingFocusRef.current = null;
      const w = targetNode.measured?.width || targetNode.width || 272;
      const h = targetNode.measured?.height || targetNode.height || 130;
      void reactFlow.setCenter(targetNode.position.x + w / 2, targetNode.position.y + h / 2, {
        zoom: 1.02,
        duration: 340,
      });
      return;
    }

    // If an objectProperty was selected, wait until at least one endpoint is in rfNodes
    const state = useOntologyStore.getState();
    const prop = state.objectProperties.find((p) => p.iri === iri);
    if (prop) {
      const endpoints = [...prop.domains, ...prop.ranges]
        .map((eIri) => reactFlow.getNode(eIri) || rfNodes.find((n) => n.id === eIri))
        .filter((n): n is OntologyClassNode => Boolean(n));
      if (endpoints.length > 0) {
        pendingFocusRef.current = null;
        const avgX =
          endpoints.reduce((sum, n) => sum + n.position.x + (n.measured?.width || 272) / 2, 0) /
          endpoints.length;
        const avgY =
          endpoints.reduce((sum, n) => sum + n.position.y + (n.measured?.height || 130) / 2, 0) /
          endpoints.length;
        void reactFlow.setCenter(avgX, avgY, { zoom: 0.95, duration: 340 });
      }
    }
  }, [focusIriRequest, rfNodes, reactFlow]);

  // Global ⌘K / Ctrl+K Search-to-Focus shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Direct Manipulation: Double-click empty canvas to create a new owl:Class
  const handlePaneClick = useCallback(
    (event: React.MouseEvent) => {
      setSelectedIri(null);
      if (event.detail !== 2) return;
      if (mode === 'public') {
        useOntologyStore.setState({
          notice: {
            design: 'Information',
            text: 'Public Viewer is read-only. Click "Fork to Sandbox" (or sign in as Admin) to double-click and create OWL classes.',
          },
        });
        return;
      }
      if (parseError) {
        useOntologyStore.setState({
          notice: {
            design: 'Negative',
            text: `Fix the Turtle syntax error on line ${parseError.line} before creating classes visually.`,
          },
        });
        return;
      }
      const flowPos = reactFlow.screenToFlowPosition({
        x: event.clientX,
        y: event.clientY,
      });
      setCreateClassPos(flowPos);
      setCreateClassOpen(true);
    },
    [mode, parseError, reactFlow, setSelectedIri]
  );

  // Direct Manipulation: Handle-drag edge creation
  const handleConnect = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target) return;
      if (mode === 'public') {
        useOntologyStore.setState({
          notice: {
            design: 'Information',
            text: 'Public Viewer is read-only. Click "Fork to Sandbox" to create semantic edges on the canvas.',
          },
        });
        return;
      }
      if (parseError) {
        useOntologyStore.setState({
          notice: {
            design: 'Negative',
            text: `Fix the Turtle syntax error on line ${parseError.line} before adding relations visually.`,
          },
        });
        return;
      }
      setPendingEdge({ source: connection.source, target: connection.target });
    },
    [mode, parseError]
  );

  const handleExportImage = useCallback(
    async (format: CanvasExportFormat) => {
      const host = canvasHostRef.current;
      const viewportEl = host?.querySelector<HTMLElement>('.react-flow__viewport');
      const markersEl = host?.querySelector<SVGSVGElement>('.webvowl-defs-svg') ?? null;
      if (!viewportEl || rfNodes.length === 0) {
        useOntologyStore.setState({
          notice: {
            design: 'Critical',
            text: 'No visible ontology nodes to export.',
          },
        });
        return;
      }
      setIsExporting(true);
      try {
        const bg = isDark ? '#12171c' : '#f5f6f7';
        const filenameBase = `${activeSlug}-${activeLensKey}-rev${revisionNumber}`;
        await exportOntologyCanvasImage({
          viewportElement: viewportEl,
          nodes: rfNodes,
          format,
          filenameBase,
          backgroundColor: bg,
          markersElement: markersEl,
        });
        useOntologyStore.setState({
          notice: {
            design: 'Positive',
            text: `Exported "${filenameBase}.${format}" (${format === 'png' ? '@2x PNG' : 'Vector SVG'}).`,
          },
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        useOntologyStore.setState({
          notice: {
            design: 'Negative',
            text: `Canvas export failed: ${msg}`,
          },
        });
      } finally {
        setIsExporting(false);
      }
    },
    [activeLensKey, activeSlug, isDark, revisionNumber, rfNodes]
  );

  useEffect(() => {
    if (!onRegisterExportHandle) return;
    onRegisterExportHandle({ exportImage: handleExportImage });
    return () => onRegisterExportHandle(null);
  }, [onRegisterExportHandle, handleExportImage]);

  const selectedClass = useMemo(
    () => (selectedIri ? classes.find((c) => c.iri === selectedIri) || null : null),
    [classes, selectedIri]
  );
  const selectedPinned = selectedClass ? Boolean(layoutMap[selectedClass.iri]?.pinned) : false;

  const handleSwitchAlgorithm = (nextAlgo: LayoutAlgorithm) => {
    setLayoutAlgorithm(nextAlgo);
    void runLayout(nextAlgo, { markDirty: true, fitAfter: true });
  };

  const handleOpenNewClassAtCenter = () => {
    if (mode === 'public') {
      useOntologyStore.setState({
        notice: {
          design: 'Information',
          text: 'Click "Fork to Sandbox" to add new OWL classes.',
        },
      });
      return;
    }
    const host = canvasHostRef.current;
    const rect = host?.getBoundingClientRect();
    const pos = rect
      ? reactFlow.screenToFlowPosition({
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
        })
      : { x: 180, y: 180 };
    setCreateClassPos(pos);
    setCreateClassOpen(true);
  };

  const handleSaveLayout = () => {
    const vp = reactFlow.getViewport();
    void saveDiagramLayout(vp);
  };

  return (
    <section className="canvas-pane" aria-label="Interactive Ontology Canvas">
      {/* Canvas Header + 5 Curated Lenses Strip */}
      <div className="pane-header canvas-pane-header">
        <div className="pane-header-title">
          <span className="pane-title-text">Visual Canvas</span>
          <Tag design="Information" colorScheme="6">
            {projected.nodes.length} / {classes.length} Classes
          </Tag>
          {parseError && (
            <Tag design="Negative" data-testid="canvas-frozen-badge">
              Frozen (Syntax Error)
            </Tag>
          )}
        </div>

        <div className="canvas-header-controls">
          <Button
            design="Default"
            icon={searchIcon}
            tooltip="Search classes & object properties (Ctrl+K / ⌘K)"
            onClick={() => setSearchOpen(true)}
            data-testid="search-focus-btn"
          >
            ⌘K Search
          </Button>
          {expandedIris.length > 0 && (
            <Button
              design="Transparent"
              icon={resetIcon}
              tooltip="Restore default lens class filter"
              onClick={resetLensFilter}
            >
              Reset Lens
            </Button>
          )}
        </div>
      </div>

      {/* Curated Diagram Lenses Bar */}
      {diagrams.length > 0 && (
        <div className="canvas-lens-bar" role="tablist" aria-label="Curated Diagram Lenses">
          {diagrams.map((d) => (
            <button
              key={d.lensKey}
              type="button"
              role="tab"
              aria-selected={d.lensKey === activeLensKey}
              title={d.description || d.name}
              className={`lens-chip ${d.lensKey === activeLensKey ? 'lens-chip-active' : ''}`}
              onClick={() => {
                selectLens(d.lensKey);
                window.requestAnimationFrame(() => {
                  void reactFlow.fitView({ padding: 0.14, duration: 260 });
                });
              }}
            >
              {d.lensKey}
            </button>
          ))}
          {activeDiagram?.name && (
            <span className="canvas-lens-active-name">{activeDiagram.name}</span>
          )}
        </div>
      )}

      {/* Interactive React Flow Canvas */}
      <div className="canvas-flow-host" ref={canvasHostRef}>
        <ReactFlow
          nodes={rfNodes}
          edges={projected.edges}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          connectionMode={ConnectionMode.Loose}
          colorMode={isDark ? 'dark' : 'light'}
          onNodesChange={handleNodesChange}
          onNodeDragStop={handleNodeDragStop}
          onNodeClick={handleNodeClick}
          onPaneClick={handlePaneClick}
          onConnect={handleConnect}
          onEdgeClick={(_e, edge) => {
            const propIri = edge.data?.propertyIri;
            if (propIri) {
              setSelectedIri(propIri);
              const line = findSubjectLine(
                useOntologyStore.getState().turtleSource,
                edge.data?.label || propIri,
                propIri
              );
              requestRevealLine(line, 1);
            } else if (edge.source) {
              setSelectedIri(edge.source);
              const srcCls = useOntologyStore
                .getState()
                .classes.find((c) => c.iri === edge.source);
              const line = findSubjectLine(
                useOntologyStore.getState().turtleSource,
                srcCls?.curie || edge.source,
                edge.source
              );
              requestRevealLine(line, 1);
            }
          }}
          fitView
          fitViewOptions={{ padding: 0.16 }}
          zoomOnDoubleClick={false}
          minZoom={0.2}
          maxZoom={2.2}
          deleteKeyCode={null}
          proOptions={{ hideAttribution: true }}
        >
          <WebVowlMarkers />
          <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} />
          <Controls showInteractive={false} />
          <MiniMap
            pannable
            zoomable
            nodeStrokeWidth={2}
            className="ontology-minimap"
          />

          {/* Canvas Layout & Direct Manipulation Toolbar */}
          <Panel position="top-left" className="canvas-floating-toolbar">
            <div className="canvas-tool-group" role="group" aria-label="Layout Algorithm">
              <button
                type="button"
                className={`canvas-seg-btn ${
                  layoutAlgorithm === 'elk-layered' ? 'canvas-seg-btn-active' : ''
                }`}
                aria-pressed={layoutAlgorithm === 'elk-layered'}
                onClick={() => handleSwitchAlgorithm('elk-layered')}
                title="ELK Layered hierarchical layout (Web Worker)"
              >
                ELK Layered
              </button>
              <button
                type="button"
                className={`canvas-seg-btn ${
                  layoutAlgorithm === 'd3-force' ? 'canvas-seg-btn-active' : ''
                }`}
                aria-pressed={layoutAlgorithm === 'd3-force'}
                onClick={() => handleSwitchAlgorithm('d3-force')}
                title="Collision-aware d3-force layout"
              >
                Force
              </button>
            </div>

            <Button
              design="Transparent"
              icon={refreshIcon}
              disabled={isLayingOut}
              tooltip="Re-run layout for unpinned nodes"
              onClick={() => void runLayout(layoutAlgorithm, { markDirty: true, fitAfter: true })}
            >
              {isLayingOut ? 'Layout…' : 'Re-layout'}
            </Button>

            <Button
              design="Transparent"
              icon={fullScreenIcon}
              tooltip="Fit visible ontology to canvas"
              onClick={() => void reactFlow.fitView({ padding: 0.14, duration: 280 })}
            >
              Fit
            </Button>

            {mode !== 'public' && (
              <Button
                design="Transparent"
                icon={addIcon}
                disabled={Boolean(parseError)}
                tooltip="Create new owl:Class (or double-click empty canvas)"
                onClick={handleOpenNewClassAtCenter}
              >
                New Class
              </Button>
            )}

            {selectedClass && (
              <div className="canvas-tool-divider" aria-hidden="true" />
            )}

            {selectedClass && (
              <>
                <Button
                  design="Transparent"
                  icon={selectedPinned ? pushpinOnIcon : pushpinOffIcon}
                  tooltip={selectedPinned ? 'Unpin selected class' : 'Pin selected class position'}
                  onClick={() => {
                    const liveNode = rfNodes.find((n) => n.id === selectedClass.iri);
                    toggleNodePin(selectedClass.iri, liveNode?.position);
                  }}
                >
                  {selectedPinned ? 'Unpin' : 'Pin'}
                </Button>
                <Button
                  design="Transparent"
                  icon={connectedIcon}
                  tooltip={`Expand 1-hop neighbors of ${selectedClass.curie}`}
                  onClick={() => expandNeighbors(selectedClass.iri)}
                >
                  Neighbors
                </Button>
                <Button
                  design="Transparent"
                  icon={treeIcon}
                  tooltip={`Expand subclasses of ${selectedClass.curie}`}
                  onClick={() => expandSubclasses(selectedClass.iri)}
                >
                  Subclasses
                </Button>
              </>
            )}

            <div className="canvas-tool-divider" aria-hidden="true" />

            <Button
              design="Transparent"
              icon={pictureIcon}
              disabled={isExporting}
              tooltip="Export diagram as vector SVG"
              onClick={() => void handleExportImage('svg')}
            >
              SVG
            </Button>
            <Button
              design="Transparent"
              icon={pictureIcon}
              disabled={isExporting}
              tooltip="Export diagram as high-DPI @2x PNG"
              onClick={() => void handleExportImage('png')}
            >
              PNG @2x
            </Button>

            {mode !== 'public' && (
              <Button
                design={layoutDirty ? 'Emphasized' : 'Transparent'}
                icon={saveIcon}
                disabled={isSavingLayout}
                tooltip={
                  mode === 'admin'
                    ? 'Save node coordinates & viewport to HANA OntologyDiagrams'
                    : 'Save node coordinates to Local Sandbox (IndexedDB)'
                }
                onClick={handleSaveLayout}
              >
                {isSavingLayout ? 'Saving…' : 'Save Layout'}
              </Button>
            )}
          </Panel>

          {/* Compact WebVOWL Visual Grammar Legend */}
          <Panel position="bottom-left" className="webvowl-legend">
            <span className="legend-item" title="rdfs:subClassOf (dashed + hollow triangle)">
              <span className="legend-swatch legend-subclass" /> ▷ subClassOf
            </span>
            <span className="legend-item" title="owl:ObjectProperty (solid + filled arrow)">
              <span className="legend-swatch legend-objprop" /> → ObjectProperty
            </span>
            <span className="legend-item" title="owl:equivalentClass (double line)">
              <span className="legend-swatch legend-equiv" /> ≡ equivalent
            </span>
            <span className="legend-item" title="owl:disjointWith (dotted)">
              <span className="legend-swatch legend-disjoint" /> ⊥ disjoint
            </span>
            {mode !== 'public' && (
              <span className="legend-hint">Double-click canvas: new class · Drag handle: new edge</span>
            )}
          </Panel>
        </ReactFlow>
      </div>

      {/* Direct Manipulation & Search Modals */}
      <CreateClassDialog
        open={createClassOpen}
        position={createClassPos}
        onClose={() => setCreateClassOpen(false)}
      />

      <CreateEdgeDialog
        open={Boolean(pendingEdge)}
        sourceIri={pendingEdge?.source ?? null}
        targetIri={pendingEdge?.target ?? null}
        onClose={() => setPendingEdge(null)}
      />

      <SearchFocusModal open={searchOpen} onClose={() => setSearchOpen(false)} />
    </section>
  );
}

export default function OntologyCanvas(props: OntologyCanvasProps) {
  return (
    <ReactFlowProvider>
      <OntologyCanvasInner {...props} />
    </ReactFlowProvider>
  );
}
