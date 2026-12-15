import { memo } from 'react';
import {
  EdgeLabelRenderer,
  getBezierPath,
  useInternalNode,
  type EdgeProps,
} from '@xyflow/react';
import type { WebVowlEdge } from '../../lib/graph-projection';
import { useOntologyStore } from '../../store/useOntologyStore';
import { findSubjectLine } from '../../editor/turtle-language';

/**
 * Compute a clean concentric cubic Bezier self-loop exiting the right edge of a
 * class card and returning to its top-right corner, fanning outward by `loopIndex`
 * so multiple self-loops (e.g. `kg:Concept` having `kg:requires`, `kg:relatedTo`,
 * and `kg:partOfPortfolio`) never overlap the card or each other.
 */
export function buildSelfLoopPath(params: {
  nodeX: number;
  nodeY: number;
  nodeWidth: number;
  nodeHeight: number;
  loopIndex: number;
}): { path: string; labelX: number; labelY: number } {
  const { nodeX, nodeY, nodeWidth, nodeHeight, loopIndex } = params;
  const radius = 52 + loopIndex * 36;
  const startX = nodeX + nodeWidth;
  const startY = nodeY + Math.min(nodeHeight * 0.42 + loopIndex * 14, nodeHeight - 16);
  const endX = nodeX + Math.max(nodeWidth * 0.58 - loopIndex * 18, 28);
  const endY = nodeY;

  const c1x = startX + radius * 1.15;
  const c1y = startY - radius * 0.25;
  const c2x = endX + radius * 0.85;
  const c2y = endY - radius * 1.05;

  const path = `M ${startX} ${startY} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${endX} ${endY}`;
  // Cubic Bezier midpoint at t = 0.5
  const labelX = 0.125 * startX + 0.375 * c1x + 0.375 * c2x + 0.125 * endX;
  const labelY = 0.125 * startY + 0.375 * c1y + 0.375 * c2y + 0.125 * endY;
  return { path, labelX, labelY };
}

/**
 * Compute a quadratic Bezier path offset perpendicularly from the chord midpoint
 * by `curveOffset` so parallel multi-edges between the same pair of classes stay
 * visually separated.
 */
export function buildOffsetQuadraticPath(params: {
  sourceX: number;
  sourceY: number;
  targetX: number;
  targetY: number;
  curveOffset: number;
}): { path: string; labelX: number; labelY: number; nx: number; ny: number } {
  const { sourceX, sourceY, targetX, targetY, curveOffset } = params;
  const dx = targetX - sourceX;
  const dy = targetY - sourceY;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;

  const midX = (sourceX + targetX) / 2;
  const midY = (sourceY + targetY) / 2;
  const ctrlX = midX + nx * curveOffset * 1.6;
  const ctrlY = midY + ny * curveOffset * 1.6;

  const path = `M ${sourceX} ${sourceY} Q ${ctrlX} ${ctrlY} ${targetX} ${targetY}`;
  // Quadratic Bezier midpoint at t = 0.5
  const labelX = 0.25 * sourceX + 0.5 * ctrlX + 0.25 * targetX;
  const labelY = 0.25 * sourceY + 0.5 * ctrlY + 0.25 * targetY;
  return { path, labelX, labelY, nx, ny };
}

/**
 * Compute two parallel offset paths (3px separation) for WebVOWL `owl:equivalentClass`
 * double-line rendering.
 */
function buildDoubleLinePaths(params: {
  sourceX: number;
  sourceY: number;
  targetX: number;
  targetY: number;
  curveOffset: number;
}): { pathA: string; pathB: string; labelX: number; labelY: number } {
  const gap = 2.4;
  const base = buildOffsetQuadraticPath(params);
  const { nx, ny } = base;
  const a = buildOffsetQuadraticPath({
    sourceX: params.sourceX + nx * gap,
    sourceY: params.sourceY + ny * gap,
    targetX: params.targetX + nx * gap,
    targetY: params.targetY + ny * gap,
    curveOffset: params.curveOffset,
  });
  const b = buildOffsetQuadraticPath({
    sourceX: params.sourceX - nx * gap,
    sourceY: params.sourceY - ny * gap,
    targetX: params.targetX - nx * gap,
    targetY: params.targetY - ny * gap,
    curveOffset: params.curveOffset,
  });
  return { pathA: a.path, pathB: b.path, labelX: base.labelX, labelY: base.labelY };
}

/**
 * Compute dynamic border intersection anchor points between two nodes so edges
 * connect cleanly to the nearest side of each TopBraid class card regardless of
 * ELK or d3-force orientation.
 */
function computeCardEdgeEndpoints(
  srcNode: { position: { x: number; y: number }; width: number; height: number },
  tgtNode: { position: { x: number; y: number }; width: number; height: number }
) {
  const sx = srcNode.position.x + srcNode.width / 2;
  const sy = srcNode.position.y + srcNode.height / 2;
  const tx = tgtNode.position.x + tgtNode.width / 2;
  const ty = tgtNode.position.y + tgtNode.height / 2;

  const clipToBox = (
    cx: number,
    cy: number,
    w: number,
    h: number,
    ox: number,
    oy: number
  ) => {
    const dx = ox - cx;
    const dy = oy - cy;
    if (dx === 0 && dy === 0) return { x: cx, y: cy };
    const hw = w / 2;
    const hh = h / 2;
    const scale = Math.min(
      dx !== 0 ? hw / Math.abs(dx) : Infinity,
      dy !== 0 ? hh / Math.abs(dy) : Infinity
    );
    return { x: cx + dx * scale, y: cy + dy * scale };
  };

  const start = clipToBox(sx, sy, srcNode.width, srcNode.height, tx, ty);
  const end = clipToBox(tx, ty, tgtNode.width, tgtNode.height, sx, sy);
  return { sourceX: start.x, sourceY: start.y, targetX: end.x, targetY: end.y };
}

function WebVowlEdgeInner({
  id,
  source,
  target,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
  selected,
}: EdgeProps<WebVowlEdge>) {
  const srcInternal = useInternalNode(source);
  const tgtInternal = useInternalNode(target);
  const setSelectedIri = useOntologyStore((s) => s.setSelectedIri);
  const requestRevealLine = useOntologyStore((s) => s.requestRevealLine);

  const edgeKind = data?.edgeKind || 'objectProperty';
  const label = data?.label || '';
  const propertyInfo = data?.propertyInfo;
  const isSelfLoop = Boolean(data?.isSelfLoop || source === target);
  const selfLoopIndex = data?.selfLoopIndex ?? 0;
  // Orient world-space curveOffset relative to this edge's (source → target) normal
  const rawCurveOffset = data?.curveOffset ?? 0;
  const curveOffset = source < target ? rawCurveOffset : -rawCurveOffset;

  // Derive card bounding boxes for crisp border clipping & self-loop routing
  const srcBox = srcInternal
    ? {
        position: srcInternal.internals.positionAbsolute,
        width: srcInternal.measured?.width || 272,
        height: srcInternal.measured?.height || 130,
      }
    : null;
  const tgtBox = tgtInternal
    ? {
        position: tgtInternal.internals.positionAbsolute,
        width: tgtInternal.measured?.width || 272,
        height: tgtInternal.measured?.height || 130,
      }
    : null;

  let sx = sourceX;
  let sy = sourceY;
  let tx = targetX;
  let ty = targetY;

  if (!isSelfLoop && srcBox && tgtBox) {
    const clipped = computeCardEdgeEndpoints(srcBox, tgtBox);
    sx = clipped.sourceX;
    sy = clipped.sourceY;
    tx = clipped.targetX;
    ty = clipped.targetY;
  }

  let primaryPath = '';
  let secondaryPath: string | null = null;
  let labelX = (sx + tx) / 2;
  let labelY = (sy + ty) / 2;

  if (isSelfLoop) {
    const loop = buildSelfLoopPath({
      nodeX: srcBox ? srcBox.position.x : sx - 136,
      nodeY: srcBox ? srcBox.position.y : sy - 60,
      nodeWidth: srcBox ? srcBox.width : 272,
      nodeHeight: srcBox ? srcBox.height : 120,
      loopIndex: selfLoopIndex,
    });
    primaryPath = loop.path;
    labelX = loop.labelX;
    labelY = loop.labelY;
  } else if (edgeKind === 'equivalentClass') {
    const dbl = buildDoubleLinePaths({
      sourceX: sx,
      sourceY: sy,
      targetX: tx,
      targetY: ty,
      curveOffset,
    });
    primaryPath = dbl.pathA;
    secondaryPath = dbl.pathB;
    labelX = dbl.labelX;
    labelY = dbl.labelY;
  } else if (Math.abs(curveOffset) > 0.5) {
    const quad = buildOffsetQuadraticPath({
      sourceX: sx,
      sourceY: sy,
      targetX: tx,
      targetY: ty,
      curveOffset,
    });
    primaryPath = quad.path;
    labelX = quad.labelX;
    labelY = quad.labelY;
  } else {
    const [bezier, lx, ly] = getBezierPath({
      sourceX: sx,
      sourceY: sy,
      targetX: tx,
      targetY: ty,
      sourcePosition,
      targetPosition,
    });
    primaryPath = bezier;
    labelX = lx;
    labelY = ly;
  }

  const handleLabelClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    const iri = data?.propertyIri || source;
    setSelectedIri(iri);
    const turtle = useOntologyStore.getState().turtleSource;
    const curie = propertyInfo?.curie || label;
    const line = findSubjectLine(turtle, curie, iri);
    requestRevealLine(line, 1);
  };

  let strokeColor = 'var(--ontology-edge-objprop, #0070f2)';
  let strokeDasharray: string | undefined;
  let markerEnd: string | undefined;
  let markerStart: string | undefined;
  let strokeWidth = selected ? 2.6 : 1.8;

  if (edgeKind === 'subClassOf') {
    strokeColor = selected
      ? 'var(--sapBrandColor, #0070f2)'
      : 'var(--ontology-edge-subclass, #556b82)';
    strokeDasharray = '6 4';
    markerEnd = selected
      ? 'url(#webvowl-subclass-arrow-selected)'
      : 'url(#webvowl-subclass-arrow)';
    strokeWidth = selected ? 2.2 : 1.6;
  } else if (edgeKind === 'objectProperty') {
    strokeColor = selected
      ? 'var(--sapActiveColor, #0040b0)'
      : 'var(--ontology-edge-objprop, #0070f2)';
    markerEnd = selected
      ? 'url(#webvowl-objprop-arrow-selected)'
      : 'url(#webvowl-objprop-arrow)';
    if (propertyInfo?.isSymmetric) {
      markerStart = 'url(#webvowl-objprop-arrow-start)';
    }
  } else if (edgeKind === 'equivalentClass') {
    strokeColor = selected
      ? 'var(--sapBrandColor, #0070f2)'
      : 'var(--ontology-edge-equiv, #256f3a)';
    strokeWidth = selected ? 2 : 1.5;
  } else if (edgeKind === 'disjointWith') {
    strokeColor = selected
      ? 'var(--sapNegativeTextColor, #aa0808)'
      : 'var(--ontology-edge-disjoint, #bb0000)';
    strokeDasharray = '2 5';
    strokeWidth = selected ? 2.4 : 1.8;
  }

  const traitBadges: string[] = [];
  if (propertyInfo?.isSymmetric) traitBadges.push('↔');
  if (propertyInfo?.isFunctional) traitBadges.push('1');
  if (propertyInfo?.isTransitive) traitBadges.push('T');

  return (
    <>
      <g
        className={`webvowl-edge webvowl-edge-${edgeKind} ${selected ? 'webvowl-edge-selected' : ''}`}
        data-testid={`webvowl-edge-${edgeKind}`}
      >
        {/* Invisible wider hit target for effortless clicking/selection */}
        <path
          id={`${id}-hit`}
          d={primaryPath}
          fill="none"
          stroke="transparent"
          strokeWidth={14}
          className="react-flow__edge-interaction"
        />
        <path
          id={id}
          d={primaryPath}
          fill="none"
          stroke={strokeColor}
          strokeWidth={strokeWidth}
          strokeDasharray={strokeDasharray}
          strokeLinecap={edgeKind === 'disjointWith' ? 'round' : 'butt'}
          markerEnd={markerEnd}
          markerStart={markerStart}
        />
        {secondaryPath && (
          <path
            d={secondaryPath}
            fill="none"
            stroke={strokeColor}
            strokeWidth={strokeWidth}
          />
        )}
      </g>

      <EdgeLabelRenderer>
        <div
          className="webvowl-edge-label-anchor nodrag nopan"
          style={{
            transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
          }}
        >
          {edgeKind === 'objectProperty' && (
            <button
              type="button"
              className={`webvowl-pill webvowl-pill-objprop ${selected ? 'webvowl-pill-selected' : ''}`}
              title={
                propertyInfo?.comment
                  ? `${propertyInfo.curie}: ${propertyInfo.comment}`
                  : propertyInfo?.curie || label
              }
              onClick={handleLabelClick}
            >
              <span>{label}</span>
              {traitBadges.length > 0 && (
                <span className="webvowl-pill-traits">{traitBadges.join('')}</span>
              )}
            </button>
          )}

          {edgeKind === 'subClassOf' && selected && (
            <span className="webvowl-pill webvowl-pill-subclass">subClassOf</span>
          )}

          {edgeKind === 'equivalentClass' && (
            <span
              className={`webvowl-pill webvowl-pill-equiv ${selected ? 'webvowl-pill-selected' : ''}`}
              title="owl:equivalentClass"
            >
              ≡
            </span>
          )}

          {edgeKind === 'disjointWith' && (
            <span
              className={`webvowl-pill webvowl-pill-disjoint ${selected ? 'webvowl-pill-selected' : ''}`}
              title="owl:disjointWith"
            >
              ⊥
            </span>
          )}
        </div>
      </EdgeLabelRenderer>
    </>
  );
}

const WebVowlEdgeComponent = memo(WebVowlEdgeInner);
export default WebVowlEdgeComponent;
