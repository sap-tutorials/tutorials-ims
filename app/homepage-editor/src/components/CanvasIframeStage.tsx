import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  PAGE_WORKSPACE_BY_SLUG,
  renderHomepageLayoutHtml,
  type RenderHomepageLayoutOptions,
} from '@tutorials/homepage-layout';
import sapThemeVarsCss from '@portal-css/sap-theme-vars.css?raw';
import homepageCss from '@portal-css/homepage.css?raw';
import { CANVAS_CHROME_CSS } from '../lib/canvas-chrome-css';
import { buildDefaultPreviewRenderOptions } from '../lib/preview-context';
import { useEditorStore, VIEWPORT_WIDTHS, type CanvasTheme } from '../store/useEditorStore';
import CanvasDocumentView from './canvas/CanvasDocumentView';

const CANVAS_FRAME_URL = '/homepage-editor-ui/canvas-frame.html';
const CANVAS_ROOT_ID = 'hp-canvas-root';
const TEST_IFRAME_SRCDOC =
  '<!DOCTYPE html><html lang="en" data-theme="light"><head></head><body><div id="hp-canvas-root"></div></body></html>';
const IS_TEST_ENV =
  import.meta.env.MODE === 'test' ||
  (typeof navigator !== 'undefined' && /HappyDOM/i.test(navigator.userAgent));

function injectStyleOnce(doc: Document, key: string, cssText: string) {
  if (!doc.head) return;
  const existing = doc.head.querySelector(`style[data-hp-injected-css="${key}"]`);
  if (existing) {
    if (existing.textContent !== cssText) {
      existing.textContent = cssText;
    }
    return;
  }
  const style = doc.createElement('style');
  style.setAttribute('data-hp-injected-css', key);
  style.textContent = cssText;
  doc.head.appendChild(style);
}

function syncIframeTheme(doc: Document, theme: CanvasTheme) {
  const root = doc.documentElement;
  if (!root) return;
  root.setAttribute('data-theme', theme);
  if (theme === 'dark') {
    root.setAttribute('data-dark', '');
    root.classList.add('dark');
  } else {
    root.removeAttribute('data-dark');
    root.classList.remove('dark');
  }
}

export default function CanvasIframeStage() {
  const present = useEditorStore((s) => s.present);
  const documentsBySlug = useEditorStore((s) => s.documentsBySlug);
  const previewContextOverrides = useEditorStore((s) => s.previewContextOverrides);
  const selectedSectionId = useEditorStore((s) => s.selectedSectionId);
  const selectedSlotId = useEditorStore((s) => s.selectedSlotId);
  const viewport = useEditorStore((s) => s.viewport);
  const canvasTheme = useEditorStore((s) => s.canvasTheme);
  const canvasMode = useEditorStore((s) => s.canvasMode);

  const selectSection = useEditorStore((s) => s.selectSection);
  const selectSlot = useEditorStore((s) => s.selectSlot);
  const updateSection = useEditorStore((s) => s.updateSection);
  const moveSection = useEditorStore((s) => s.moveSection);
  const duplicateSection = useEditorStore((s) => s.duplicateSection);
  const toggleSectionVisibility = useEditorStore((s) => s.toggleSectionVisibility);
  const removeSection = useEditorStore((s) => s.removeSection);
  const reorderShelfSlots = useEditorStore((s) => s.reorderShelfSlots);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [mountNode, setMountNode] = useState<HTMLElement | null>(null);

  const wsMeta = PAGE_WORKSPACE_BY_SLUG[present.pageSlug];
  const widthPx = VIEWPORT_WIDTHS[viewport];

  const initializeIframeDocument = useCallback(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    let doc: Document | null = null;
    try {
      doc = iframe.contentDocument;
    } catch {
      return;
    }
    if (!doc || !doc.body) return;

    // In real browsers, wait for canvas-frame.html (which contains #hp-canvas-root)
    // to finish loading rather than mounting into the transient initial about:blank.
    let root = doc.getElementById(CANVAS_ROOT_ID);
    if (!root) {
      if (doc.URL === 'about:blank' && !IS_TEST_ENV) {
        return;
      }
      root = doc.createElement('div');
      root.id = CANVAS_ROOT_ID;
      doc.body.appendChild(root);
    }

    injectStyleOnce(doc, 'sap-theme-vars', sapThemeVarsCss);
    injectStyleOnce(doc, 'homepage', homepageCss);
    injectStyleOnce(doc, 'canvas-chrome', CANVAS_CHROME_CSS);

    syncIframeTheme(doc, useEditorStore.getState().canvasTheme);

    setMountNode((prev) => (prev === root ? prev : root));
  }, []);

  // Attempt immediate initialization (handles synchronous happy-dom & already-loaded iframes)
  useEffect(() => {
    initializeIframeDocument();
  }, [initializeIframeDocument]);

  // Synchronize canvasTheme onto the same-origin iframe document immediately on toggle
  useEffect(() => {
    const doc = iframeRef.current?.contentDocument;
    if (doc) {
      syncIframeTheme(doc, canvasTheme);
    }
  }, [canvasTheme, mountNode]);

  const previewRenderOptions = useMemo(
    () =>
      buildDefaultPreviewRenderOptions(
        documentsBySlug,
        previewContextOverrides as Partial<RenderHomepageLayoutOptions> | null,
      ),
    [documentsBySlug, previewContextOverrides],
  );

  // Render exact zero-React public SSR HTML when in Full SSR Preview mode
  const ssrHtml = useMemo(() => {
    if (canvasMode !== 'ssr-preview') return '';
    return renderHomepageLayoutHtml(present, {
      ...previewRenderOptions,
      dark: canvasTheme === 'dark',
    });
  }, [canvasMode, present, previewRenderOptions, canvasTheme]);

  return (
    <main className="hp-pane-canvas" aria-label="WYSIWYG preview canvas" data-testid="pane-canvas">
      <div className="hp-stage-meta-bar">
        <span>
          <strong>{wsMeta.label}</strong> ({wsMeta.route}) · Key: <code>{wsMeta.pageKey}</code>
          {selectedSlotId ? ` · Card selected` : ''}
        </span>
        <span data-testid="canvas-viewport-indicator">
          {viewport} · {widthPx}px · {canvasTheme} · {canvasMode}
        </span>
      </div>

      <div className="hp-stage-scroll">
        <div
          className="hp-stage-viewport"
          data-testid="canvas-viewport-frame"
          data-viewport={viewport}
          data-canvas-theme={canvasTheme}
          data-canvas-mode={canvasMode}
          style={{ maxWidth: `${widthPx}px` }}
        >
          <iframe
            ref={iframeRef}
            src={CANVAS_FRAME_URL}
            srcDoc={IS_TEST_ENV ? TEST_IFRAME_SRCDOC : undefined}
            sandbox="allow-same-origin"
            title={`Preview canvas for ${wsMeta.label} (${wsMeta.route})`}
            className="hp-canvas-iframe"
            data-testid="canvas-iframe"
            onLoad={initializeIframeDocument}
          />
          {mountNode &&
            createPortal(
              canvasMode === 'wysiwyg' ? (
                <CanvasDocumentView
                  document={present}
                  interactive
                  dark={canvasTheme === 'dark'}
                  selectedSectionId={selectedSectionId}
                  selectedSlotId={selectedSlotId}
                  onSelectSection={selectSection}
                  onSelectSlot={selectSlot}
                  onUpdateSection={updateSection}
                  onMoveSection={moveSection}
                  onDuplicateSection={duplicateSection}
                  onToggleVisibility={toggleSectionVisibility}
                  onDeleteSection={removeSection}
                  onReorderShelfSlots={reorderShelfSlots}
                  renderOptions={previewRenderOptions}
                />
              ) : (
                <div
                  className="hp-ssr-preview-host"
                  data-testid="canvas-ssr-preview"
                  onClick={(e) => {
                    if ((e.target as HTMLElement | null)?.closest('a')) {
                      e.preventDefault();
                    }
                  }}
                  dangerouslySetInnerHTML={{ __html: ssrHtml }}
                />
              ),
              mountNode,
            )}
        </div>
      </div>
    </main>
  );
}
