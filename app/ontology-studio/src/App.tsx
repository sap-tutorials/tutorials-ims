import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { BusyIndicator } from '@ui5/webcomponents-react/BusyIndicator';
import { Button } from '@ui5/webcomponents-react/Button';
import { MessageStrip } from '@ui5/webcomponents-react/MessageStrip';
import { Text } from '@ui5/webcomponents-react/Text';
import StudioShellBar from './components/StudioShellBar';
import OntologyCanvas, { type OntologyCanvasExportHandle } from './components/OntologyCanvas';
import PrefixManagerDialog from './components/PrefixManagerDialog';
import SaveRevisionDialog from './components/SaveRevisionDialog';
import OntologyInspector from './components/inspector/OntologyInspector';
import SampleInstancesDrawer from './components/drawers/SampleInstancesDrawer';
import HanaMappingDrawer from './components/drawers/HanaMappingDrawer';
import RevisionHistoryDrawer from './components/drawers/RevisionHistoryDrawer';
import { useOntologyStore } from './store/useOntologyStore';
import type { CanvasExportFormat } from './lib/canvas-export';

// Lazy-load Monaco Turtle editor & SPARQL Scratchpad into the dedicated `monaco` chunk
const TurtleEditor = lazy(() => import('./components/TurtleEditor'));
const SparqlScratchpadDrawer = lazy(
  () => import('./components/drawers/SparqlScratchpadDrawer')
);

export default function App() {
  const bootstrap = useOntologyStore((s) => s.bootstrap);
  const isLoading = useOntologyStore((s) => s.isLoading);
  const loadError = useOntologyStore((s) => s.loadError);
  const notice = useOntologyStore((s) => s.notice);
  const clearNotice = useOntologyStore((s) => s.clearNotice);
  const inspectorOpen = useOntologyStore((s) => s.inspectorOpen);
  const setInspectorOpen = useOntologyStore((s) => s.setInspectorOpen);
  const toggleInspector = useOntologyStore((s) => s.toggleInspector);
  const selectedIri = useOntologyStore((s) => s.selectedIri);
  const activeSlug = useOntologyStore((s) => s.activeSlug);
  const classes = useOntologyStore((s) => s.classes);
  const sparqlQueryRequest = useOntologyStore((s) => s.sparqlQueryRequest);

  const [prefixDialogOpen, setPrefixDialogOpen] = useState(false);
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const [historyDialogOpen, setHistoryDialogOpen] = useState(false);
  const [sparqlOpen, setSparqlOpen] = useState(false);
  const [sparqlHeight, setSparqlHeight] = useState(320);
  const [sampleInstancesClassIri, setSampleInstancesClassIri] = useState<string | null>(null);
  const [hanaMappingsOpen, setHanaMappingsOpen] = useState(false);
  const [hanaMappingsClassIri, setHanaMappingsClassIri] = useState<string | null>(null);
  const [splitPercent, setSplitPercent] = useState(56);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const canvasExportRef = useRef<OntologyCanvasExportHandle | null>(null);
  const draggingRef = useRef(false);

  const handleRegisterExportHandle = useCallback(
    (handle: OntologyCanvasExportHandle | null) => {
      canvasExportRef.current = handle;
    },
    []
  );

  const handleExportCanvasImage = useCallback((format: CanvasExportFormat) => {
    void canvasExportRef.current?.exportImage(format);
  }, []);

  const handleOpenSampleInstances = useCallback((classIri: string) => {
    setSampleInstancesClassIri(classIri);
  }, []);

  const handleOpenHanaMappings = useCallback(
    (classIri?: string | null) => {
      const resolvedClassIri =
        classIri === undefined
          ? selectedIri && classes.some((c) => c.iri === selectedIri)
            ? selectedIri
            : null
          : classIri;
      setHanaMappingsClassIri(resolvedClassIri);
      setHanaMappingsOpen(true);
    },
    [selectedIri, classes]
  );

  // Close/reset drawer targets cleanly on workspace switch
  useEffect(() => {
    setSampleInstancesClassIri(null);
    setHanaMappingsOpen(false);
    setHanaMappingsClassIri(null);
    setHistoryDialogOpen(false);
  }, [activeSlug]);

  // Auto-open SPARQL Scratchpad whenever a Class Card or Inspector requests a 1-click query
  useEffect(() => {
    if (sparqlQueryRequest) {
      setSparqlOpen(true);
    }
  }, [sparqlQueryRequest]);

  // Global Alt+Shift+Q shortcut to toggle SPARQL 1.1 Scratchpad (unreserved across macOS/Windows/Linux)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'q') {
        e.preventDefault();
        setSparqlOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Clear stale drawer target IRIs if the targeted class is deleted
  useEffect(() => {
    if (sampleInstancesClassIri && !classes.some((c) => c.iri === sampleInstancesClassIri)) {
      setSampleInstancesClassIri(null);
    }
    if (hanaMappingsClassIri && !classes.some((c) => c.iri === hanaMappingsClassIri)) {
      setHanaMappingsClassIri(null);
    }
  }, [classes, sampleInstancesClassIri, hanaMappingsClassIri]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const initialSlug = params.get('slug') || undefined;
    const initialLens = (params.get('lens') || '').trim();
    const initialFocus = (params.get('focus') || '').trim();
    const initialSparql = (params.get('sparql') || '').trim();

    void bootstrap(initialSlug).then(() => {
      const store = useOntologyStore.getState();
      if (initialLens && store.diagrams.some((d) => d.lensKey === initialLens)) {
        store.selectLens(initialLens);
      }
      if (initialFocus) {
        const match = store.classes.find(
          (c) => c.iri === initialFocus || c.curie === initialFocus
        );
        if (match) {
          store.revealIrisInView([match.iri]);
          store.setSelectedIri(match.iri);
          store.requestFocusIri(match.iri);
        }
      }
      if (initialSparql) {
        store.requestSparqlQuery(initialSparql, 'From Knowledge Graph Explorer');
      }
    });
  }, [bootstrap]);

  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      if (!draggingRef.current || !splitContainerRef.current) return;
      const rect = splitContainerRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;
      const rawPct = ((e.clientX - rect.left) / rect.width) * 100;
      setSplitPercent(Math.min(78, Math.max(24, rawPct)));
    };
    const onPointerUp = () => {
      draggingRef.current = false;
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, []);

  return (
    <div className="ontology-studio-shell">
      <StudioShellBar
        onOpenPrefixManager={() => setPrefixDialogOpen(true)}
        onOpenSaveDialog={() => setSaveDialogOpen(true)}
        onExportCanvasImage={handleExportCanvasImage}
        onToggleInspector={toggleInspector}
        sparqlOpen={sparqlOpen}
        onToggleSparql={() => setSparqlOpen((v) => !v)}
        onOpenHistory={() => setHistoryDialogOpen(true)}
        onOpenHanaMappings={() =>
          handleOpenHanaMappings(
            selectedIri && classes.some((c) => c.iri === selectedIri) ? selectedIri : null
          )
        }
      />

      {notice && (
        <div className="studio-notice-bar">
          <MessageStrip design={notice.design} onClose={clearNotice}>
            {notice.text}
          </MessageStrip>
        </div>
      )}

      {loadError ? (
        <main className="studio-error-state">
          <MessageStrip design="Negative" hideCloseButton>
            Could not load Knowledge Graph ontology: {loadError}
          </MessageStrip>
          <Button design="Emphasized" onClick={() => void bootstrap()}>
            Retry
          </Button>
        </main>
      ) : (
        <main className="studio-workspace">
          {isLoading && (
            <div className="studio-loading-overlay">
              <BusyIndicator active size="L" text="Loading Knowledge Graph ontology…" />
            </div>
          )}

          <div className="studio-split-area" ref={splitContainerRef}>
            <div className="split-left" style={{ width: `${splitPercent}%` }}>
              <OntologyCanvas onRegisterExportHandle={handleRegisterExportHandle} />
            </div>

            <div
              className="split-divider"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize Visual Canvas and Turtle Editor panes"
              tabIndex={0}
              onPointerDown={() => {
                draggingRef.current = true;
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft') setSplitPercent((p) => Math.max(24, p - 4));
                if (e.key === 'ArrowRight') setSplitPercent((p) => Math.min(78, p + 4));
              }}
            />

            <div className="split-right" style={{ width: `${100 - splitPercent}%` }}>
              <Suspense
                fallback={
                  <div className="monaco-loading">
                    <Text>Loading Turtle 1.1 Editor…</Text>
                  </div>
                }
              >
                <TurtleEditor />
              </Suspense>
            </div>
          </div>

          {inspectorOpen && (
            <OntologyInspector
              onOpenSampleInstances={handleOpenSampleInstances}
              onOpenHanaMappings={handleOpenHanaMappings}
              onClose={() => setInspectorOpen(false)}
            />
          )}
        </main>
      )}

      {!loadError && sparqlOpen && (
        <Suspense
          fallback={
            <div className="sparql-drawer sparql-loading-fallback" style={{ height: `${sparqlHeight}px` }}>
              <Text>Loading SPARQL 1.1 Scratchpad…</Text>
            </div>
          }
        >
          <SparqlScratchpadDrawer
            open={sparqlOpen}
            height={sparqlHeight}
            onResizeHeight={setSparqlHeight}
            onClose={() => setSparqlOpen(false)}
          />
        </Suspense>
      )}

      <PrefixManagerDialog
        open={prefixDialogOpen}
        onClose={() => setPrefixDialogOpen(false)}
      />

      <SaveRevisionDialog
        open={saveDialogOpen}
        onClose={() => setSaveDialogOpen(false)}
      />

      <RevisionHistoryDrawer
        open={historyDialogOpen}
        onClose={() => setHistoryDialogOpen(false)}
      />

      <SampleInstancesDrawer
        open={Boolean(sampleInstancesClassIri)}
        classIri={sampleInstancesClassIri}
        onClose={() => setSampleInstancesClassIri(null)}
      />

      <HanaMappingDrawer
        open={hanaMappingsOpen}
        classIri={hanaMappingsClassIri}
        onClose={() => setHanaMappingsOpen(false)}
      />
    </div>
  );
}
