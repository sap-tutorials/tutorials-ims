import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Node } from '@xyflow/react';

const { mockToSvg, mockToPng } = vi.hoisted(() => ({
  mockToSvg: vi.fn(),
  mockToPng: vi.fn(),
}));

vi.mock('html-to-image', () => ({
  toSvg: (...args: unknown[]) => mockToSvg(...args),
  toPng: (...args: unknown[]) => mockToPng(...args),
}));

import { exportOntologyCanvasImage } from '../lib/canvas-export';

function buildDomWithSiblingMarkers() {
  const root = document.createElement('div');
  root.className = 'react-flow';

  const markersSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  markersSvg.setAttribute('class', 'webvowl-defs-svg');
  markersSvg.innerHTML = `<defs>
    <marker id="webvowl-subclass-arrow">
      <path d="M 1 2 L 12 7 L 1 12 Z" fill="var(--sapTile_Background, #ffffff)" stroke="var(--ontology-edge-subclass, #556b82)" />
    </marker>
    <marker id="webvowl-objprop-arrow">
      <path d="M 1 1.5 L 11 6 L 1 10.5 Z" fill="var(--ontology-edge-objprop, #0070f2)" />
    </marker>
  </defs>`;

  const viewport = document.createElement('div');
  viewport.className = 'react-flow__viewport';

  root.appendChild(markersSvg);
  root.appendChild(viewport);
  document.body.appendChild(root);

  return { root, markersSvg, viewport };
}

const SAMPLE_NODES: Node[] = [
  {
    id: 'https://developers.sap.com/kg/Concept',
    position: { x: 100, y: 120 },
    measured: { width: 272, height: 140 },
    data: {},
  },
];

describe('Canvas SVG / @2x PNG Export with WebVOWL Markers (#3473 PR 3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = '';
  });

  it('injects WebVOWL <defs> markers into viewportElement during SVG export, resolves CSS vars, and cleans up afterwards', async () => {
    const { viewport } = buildDomWithSiblingMarkers();
    let defsPresentDuringCapture = false;
    let resolvedFill = '';

    mockToSvg.mockImplementation(async (el: HTMLElement) => {
      const injected = el.querySelector('svg[data-export-injected-defs="true"]');
      defsPresentDuringCapture = Boolean(
        injected &&
          injected.querySelector('#webvowl-subclass-arrow') &&
          injected.querySelector('#webvowl-objprop-arrow')
      );
      resolvedFill =
        injected?.querySelector('#webvowl-objprop-arrow path')?.getAttribute('fill') || '';
      return 'data:image/svg+xml;charset=utf-8,<svg/>';
    });

    const dataUrl = await exportOntologyCanvasImage({
      viewportElement: viewport,
      nodes: SAMPLE_NODES,
      format: 'svg',
      filenameBase: 'core-full-rev1',
      backgroundColor: '#f5f6f7',
    });

    expect(dataUrl).toContain('data:image/svg+xml');
    expect(defsPresentDuringCapture).toBe(true);
    // CSS var(--ontology-edge-objprop, #0070f2) resolved to concrete color
    expect(resolvedFill).not.toContain('var(');
    expect(resolvedFill).toBe('#0070f2');
    // Injected clone cleaned up after export
    expect(viewport.querySelector('svg[data-export-injected-defs="true"]')).toBeNull();
  });

  it('exports @2x PNG with pixelRatio: 2 and cleans up injected markers even if capture fails', async () => {
    const { viewport, markersSvg } = buildDomWithSiblingMarkers();

    mockToPng.mockImplementationOnce(async (el: HTMLElement, opts: { pixelRatio?: number }) => {
      expect(el.querySelector('#webvowl-subclass-arrow')).not.toBeNull();
      expect(opts.pixelRatio).toBe(2);
      return 'data:image/png;base64,AAAA';
    });

    const pngUrl = await exportOntologyCanvasImage({
      viewportElement: viewport,
      nodes: SAMPLE_NODES,
      format: 'png',
      filenameBase: 'core-full-rev1',
      backgroundColor: '#12171c',
      markersElement: markersSvg,
    });
    expect(pngUrl).toBe('data:image/png;base64,AAAA');
    expect(viewport.querySelector('svg[data-export-injected-defs="true"]')).toBeNull();

    // Verify finally cleanup when html-to-image throws
    mockToPng.mockRejectedValueOnce(new Error('canvas tainted'));
    await expect(
      exportOntologyCanvasImage({
        viewportElement: viewport,
        nodes: SAMPLE_NODES,
        format: 'png',
        filenameBase: 'core-full-rev1',
        backgroundColor: '#12171c',
        markersElement: markersSvg,
      })
    ).rejects.toThrow('canvas tainted');
    expect(viewport.querySelector('svg[data-export-injected-defs="true"]')).toBeNull();
  });
});
