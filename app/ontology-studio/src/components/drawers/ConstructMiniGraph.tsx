import { useMemo } from 'react';
import { compactIri, NS } from '@tutorials/ontology/constants.js';
import { parseRdfFormat } from '@tutorials/ontology/format-converters.js';

export const MAX_MINI_GRAPH_TRIPLES = 50;

export interface ConstructMiniGraphProps {
  turtle: string;
  acceptMime?: string;
  prefixes: Record<string, string>;
  focusableIris?: ReadonlySet<string>;
  onSelectIri?: (iri: string) => void;
}

interface MiniNode {
  id: string;
  label: string;
  fullValue: string;
  kind: 'iri' | 'blank' | 'literal';
  isSubject: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface MiniEdge {
  id: string;
  sourceId: string;
  targetId: string;
  label: string;
  predicateIri: string;
}

function truncateLabel(text: string, maxLen = 28): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1)}…`;
}

export function buildMiniGraphLayout(
  rdfSource: string,
  prefixes: Record<string, string>,
  acceptMime = 'text/turtle'
): {
  nodes: MiniNode[];
  edges: MiniEdge[];
  totalTriples: number;
  shownTriples: number;
  parseError: string | null;
} {
  if (!rdfSource || !rdfSource.trim()) {
    return { nodes: [], edges: [], totalTriples: 0, shownTriples: 0, parseError: null };
  }

  let parsed: { store: import('n3').Store; prefixes: Record<string, string> };
  try {
    parsed = parseRdfFormat(rdfSource, acceptMime || 'text/turtle');
  } catch (err) {
    return {
      nodes: [],
      edges: [],
      totalTriples: 0,
      shownTriples: 0,
      parseError: err instanceof Error ? err.message : String(err),
    };
  }

  const mergedPrefixes = { ...prefixes, ...parsed.prefixes };
  const allQuads = parsed.store.getQuads(null, null, null, null);
  const totalTriples = allQuads.length;
  const shownQuads = allQuads.slice(0, MAX_MINI_GRAPH_TRIPLES);

  if (shownQuads.length === 0) {
    return { nodes: [], edges: [], totalTriples: 0, shownTriples: 0, parseError: null };
  }

  // Collect rdfs:label map so IRIs display human-friendly hints when available
  const labelByIri = new Map<string, string>();
  for (const q of shownQuads) {
    if (q.predicate.value === `${NS.RDFS}label` && q.object.termType === 'Literal') {
      labelByIri.set(q.subject.value, q.object.value);
    }
  }

  const nodeMap = new Map<string, MiniNode>();
  const ensureNode = (
    term: { termType: string; value: string },
    isSubject: boolean
  ): MiniNode => {
    const kind: MiniNode['kind'] =
      term.termType === 'Literal'
        ? 'literal'
        : term.termType === 'BlankNode'
          ? 'blank'
          : 'iri';
    const key = `${kind}::${term.value}`;
    const existing = nodeMap.get(key);
    if (existing) {
      if (isSubject) existing.isSubject = true;
      return existing;
    }

    const baseLabel =
      kind === 'iri'
        ? labelByIri.get(term.value) || compactIri(term.value, mergedPrefixes)
        : kind === 'blank'
          ? `_:${term.value}`
          : `"${term.value}"`;
    const display = truncateLabel(baseLabel, 26);
    const width = Math.min(210, Math.max(88, display.length * 7.2 + 22));
    const height = 30;
    const node: MiniNode = {
      id: key,
      label: display,
      fullValue: term.value,
      kind,
      isSubject,
      x: 0,
      y: 0,
      width,
      height,
    };
    nodeMap.set(key, node);
    return node;
  };

  const edges: MiniEdge[] = [];
  shownQuads.forEach((q, idx) => {
    const sNode = ensureNode(q.subject, true);
    const oNode = ensureNode(q.object, false);
    const predLabel =
      q.predicate.value === `${NS.RDF}type`
        ? 'a'
        : truncateLabel(compactIri(q.predicate.value, mergedPrefixes), 22);
    edges.push({
      id: `e-${idx}`,
      sourceId: sNode.id,
      targetId: oNode.id,
      label: predLabel,
      predicateIri: q.predicate.value,
    });
  });

  // Deterministic concentric/layered layout: subjects on inner ring (or left column),
  // pure targets/literals on outer ring so arrows stay crisp and legible.
  const allNodes = [...nodeMap.values()];
  const subjects = allNodes.filter((n) => n.isSubject);
  const targets = allNodes.filter((n) => !n.isSubject);

  const cx = 420;
  const cy = 220;

  if (subjects.length === 1 && targets.length > 0) {
    subjects[0].x = cx;
    subjects[0].y = cy;
    const radius = Math.min(185, Math.max(125, targets.length * 18));
    targets.forEach((node, i) => {
      const angle = (2 * Math.PI * i) / targets.length - Math.PI / 2;
      node.x = Math.round(cx + Math.cos(angle) * radius * 1.45);
      node.y = Math.round(cy + Math.sin(angle) * radius * 0.92);
    });
  } else {
    const innerRadius = subjects.length <= 1 ? 0 : Math.min(130, Math.max(85, subjects.length * 22));
    subjects.forEach((node, i) => {
      const angle = (2 * Math.PI * i) / Math.max(1, subjects.length) - Math.PI / 2;
      node.x = Math.round(cx + Math.cos(angle) * innerRadius * 1.35);
      node.y = Math.round(cy + Math.sin(angle) * innerRadius * 0.85);
    });

    const outerRadius = Math.min(205, Math.max(155, innerRadius + 85));
    targets.forEach((node, i) => {
      const angle = (2 * Math.PI * i) / Math.max(1, targets.length) - Math.PI / 2 + 0.25;
      node.x = Math.round(cx + Math.cos(angle) * outerRadius * 1.5);
      node.y = Math.round(cy + Math.sin(angle) * outerRadius * 0.92);
    });
  }

  return {
    nodes: allNodes,
    edges,
    totalTriples,
    shownTriples: shownQuads.length,
    parseError: null,
  };
}

export default function ConstructMiniGraph({
  turtle,
  acceptMime = 'text/turtle',
  prefixes,
  focusableIris,
  onSelectIri,
}: ConstructMiniGraphProps) {
  const graph = useMemo(
    () => buildMiniGraphLayout(turtle, prefixes, acceptMime),
    [turtle, prefixes, acceptMime]
  );

  if (graph.parseError) {
    return (
      <div className="sparql-minigraph-empty" data-testid="construct-minigraph-error">
        Could not parse graph result ({acceptMime}) into mini-graph: {graph.parseError}
      </div>
    );
  }

  if (graph.nodes.length === 0) {
    return (
      <div className="sparql-minigraph-empty" data-testid="construct-minigraph-empty">
        No RDF triples returned in CONSTRUCT result.
      </div>
    );
  }

  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const n of graph.nodes) {
    minX = Math.min(minX, n.x - n.width / 2 - 24);
    maxX = Math.max(maxX, n.x + n.width / 2 + 24);
    minY = Math.min(minY, n.y - n.height / 2 - 24);
    maxY = Math.max(maxY, n.y + n.height / 2 + 24);
  }
  const vbWidth = Math.max(480, Math.round(maxX - minX));
  const vbHeight = Math.max(240, Math.round(maxY - minY));

  return (
    <div className="sparql-minigraph-wrap" data-testid="construct-minigraph">
      <div className="sparql-minigraph-meta">
        <span>
          {graph.nodes.length} nodes · {graph.shownTriples} triples
          {graph.totalTriples > graph.shownTriples
            ? ` (capped from ${graph.totalTriples})`
            : ''}
        </span>
      </div>
      <svg
        className="sparql-minigraph-svg"
        viewBox={`${Math.round(minX)} ${Math.round(minY)} ${vbWidth} ${vbHeight}`}
        role="img"
        aria-label={`CONSTRUCT RDF subgraph with ${graph.nodes.length} nodes and ${graph.shownTriples} triples`}
      >
        <defs>
          <marker
            id="sparql-mini-arrow"
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--ontology-edge-objprop, #0070f2)" />
          </marker>
        </defs>

        {graph.edges.map((edge) => {
          const src = nodeById.get(edge.sourceId);
          const tgt = nodeById.get(edge.targetId);
          if (!src || !tgt) return null;
          const midX = (src.x + tgt.x) / 2;
          const midY = (src.y + tgt.y) / 2;
          return (
            <g key={edge.id} className="sparql-mini-edge">
              <line
                x1={src.x}
                y1={src.y}
                x2={tgt.x}
                y2={tgt.y}
                stroke="var(--ontology-edge-objprop, #0070f2)"
                strokeWidth="1.4"
                strokeOpacity="0.7"
                markerEnd="url(#sparql-mini-arrow)"
              />
              <text
                x={midX}
                y={midY - 4}
                textAnchor="middle"
                className="sparql-mini-edge-label"
              >
                {edge.label}
              </text>
            </g>
          );
        })}

        {graph.nodes.map((node) => {
          const clickable =
            node.kind === 'iri' &&
            Boolean(onSelectIri) &&
            (!focusableIris || focusableIris.has(node.fullValue));
          return (
            <g
              key={node.id}
              transform={`translate(${node.x - node.width / 2}, ${node.y - node.height / 2})`}
              className={`sparql-mini-node sparql-mini-node-${node.kind}${
                clickable ? ' sparql-mini-node-clickable' : ''
              }`}
              onClick={clickable ? () => onSelectIri?.(node.fullValue) : undefined}
              data-testid={`minigraph-node-${node.label}`}
            >
              <title>{node.fullValue}</title>
              <rect
                width={node.width}
                height={node.height}
                rx={node.kind === 'literal' ? 4 : 15}
                ry={node.kind === 'literal' ? 4 : 15}
              />
              <text x={node.width / 2} y={node.height / 2 + 4} textAnchor="middle">
                {node.label}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
