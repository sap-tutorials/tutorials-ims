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
 * Export the current React Flow diagram viewport as `.svg` or `@2x` `.png`.
 * Uses `html-to-image` (`toSvg` / `toPng` with `pixelRatio: 2`) and fits all
 * visible nodes into a clean padded frame with the active SAP Horizon canvas background.
 */
export async function exportOntologyCanvasImage(params: {
  viewportElement: HTMLElement;
  nodes: Node[];
  format: CanvasExportFormat;
  filenameBase: string;
  backgroundColor: string;
}): Promise<string> {
  const { viewportElement, nodes, format, filenameBase, backgroundColor } = params;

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

  const dataUrl =
    format === 'svg'
      ? await toSvg(viewportElement, options)
      : await toPng(viewportElement, { ...options, pixelRatio: 2 });

  const ext = format === 'svg' ? 'svg' : 'png';
  triggerDataUrlDownload(`${filenameBase}.${ext}`, dataUrl);
  return dataUrl;
}
