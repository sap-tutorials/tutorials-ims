import { toPng, toSvg } from 'html-to-image';
import { getNodesBounds, getViewportForBounds, type Node } from '@xyflow/react';

export type CanvasExportFormat = 'svg' | 'png';

const IMAGE_PADDING = 48;
const MIN_EXPORT_WIDTH = 1024;
const MIN_EXPORT_HEIGHT = 640;

function triggerDataUrlDownload(filename: string, dataUrl: string): void {
  const link = document.createElement('a');
  link.href = dataUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

/**
 * Resolve `var(--token, fallback)` CSS custom property references inside cloned
 * SVG marker attributes so exported standalone `.svg` and `@2x .png` files render
 * crisp WebVOWL arrowheads even outside the page stylesheet.
 */
function resolveSvgCssVars(svgRoot: SVGSVGElement): void {
  const computed =
    typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
      ? window.getComputedStyle(document.documentElement)
      : null;

  const resolveValue = (raw: string): string =>
    raw.replace(/var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,\s*([^)]+))?\)/g, (_m, varName, fallback) => {
      const resolved = computed?.getPropertyValue(varName)?.trim();
      return resolved || (fallback ? fallback.trim() : '');
    });

  for (const el of svgRoot.querySelectorAll('*')) {
    for (const attr of ['fill', 'stroke']) {
      const val = el.getAttribute(attr);
      if (val && val.includes('var(')) {
        el.setAttribute(attr, resolveValue(val));
      }
    }
  }
}

/**
 * Export the current React Flow diagram viewport as `.svg` or `@2x` `.png`.
 * Temporarily injects a resolved clone of the WebVOWL `<svg><defs>` markers into
 * `viewportElement` so `url(#webvowl-*)` arrowheads render reliably in exported
 * images, and always cleans up the injected clone in `finally`.
 */
export async function exportOntologyCanvasImage(params: {
  viewportElement: HTMLElement;
  nodes: Node[];
  format: CanvasExportFormat;
  filenameBase: string;
  backgroundColor: string;
  markersElement?: SVGSVGElement | null;
}): Promise<string> {
  const { viewportElement, nodes, format, filenameBase, backgroundColor, markersElement } = params;

  const nodesBounds = getNodesBounds(nodes);
  const imageWidth = Math.max(
    MIN_EXPORT_WIDTH,
    Math.ceil(nodesBounds.width + IMAGE_PADDING * 2)
  );
  const imageHeight = Math.max(
    MIN_EXPORT_HEIGHT,
    Math.ceil(nodesBounds.height + IMAGE_PADDING * 2)
  );
  const viewport = getViewportForBounds(
    nodesBounds,
    imageWidth,
    imageHeight,
    0.25,
    1.5,
    0.08
  );

  // Locate WebVOWL `<defs>` markers (rendered as a sibling of `.react-flow__viewport`)
  // and clone them inside `viewportElement` for the duration of capture.
  const sourceMarkers =
    markersElement ??
    viewportElement.closest('.react-flow')?.querySelector<SVGSVGElement>('.webvowl-defs-svg') ??
    null;

  let injectedClone: SVGSVGElement | null = null;
  if (sourceMarkers && !viewportElement.contains(sourceMarkers)) {
    injectedClone = sourceMarkers.cloneNode(true) as SVGSVGElement;
    injectedClone.setAttribute('data-export-injected-defs', 'true');
    resolveSvgCssVars(injectedClone);
    viewportElement.insertBefore(injectedClone, viewportElement.firstChild);
  }

  const options = {
    backgroundColor,
    width: imageWidth,
    height: imageHeight,
    style: {
      width: `${imageWidth}px`,
      height: `${imageHeight}px`,
      transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
    },
    filter: (el: HTMLElement) => {
      if (!el?.classList) return true;
      return (
        !el.classList.contains('react-flow__controls') &&
        !el.classList.contains('react-flow__minimap') &&
        !el.classList.contains('react-flow__panel')
      );
    },
  };

  try {
    const dataUrl =
      format === 'svg'
        ? await toSvg(viewportElement, options)
        : await toPng(viewportElement, { ...options, pixelRatio: 2 });

    const ext = format === 'svg' ? 'svg' : 'png';
    triggerDataUrlDownload(`${filenameBase}.${ext}`, dataUrl);
    return dataUrl;
  } finally {
    if (injectedClone && injectedClone.parentNode === viewportElement) {
      viewportElement.removeChild(injectedClone);
    }
  }
}
