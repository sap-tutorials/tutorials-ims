/**
 * Dedicated WebVOWL SVG `<defs>` marker definitions rendered inside `<ReactFlow>` (#3473 PR 3).
 * - `webvowl-subclass-arrow`: Hollow/unfilled triangle `▷` for `rdfs:subClassOf`
 * - `webvowl-objprop-arrow`: Filled Horizon arrowhead for `owl:ObjectProperty`
 * - `webvowl-objprop-arrow-start`: Reverse filled arrowhead for `owl:SymmetricProperty` (`↔`)
 */
export default function WebVowlMarkers() {
  return (
    <svg className="webvowl-defs-svg" aria-hidden="true">
      <defs>
        {/* rdfs:subClassOf hollow triangle ▷ */}
        <marker
          id="webvowl-subclass-arrow"
          viewBox="0 0 14 14"
          refX="12"
          refY="7"
          markerWidth="12"
          markerHeight="12"
          orient="auto-start-reverse"
          markerUnits="userSpaceOnUse"
        >
          <path
            d="M 1 2 L 12 7 L 1 12 Z"
            fill="var(--sapTile_Background, #ffffff)"
            stroke="var(--ontology-edge-subclass, #556b82)"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
        </marker>

        <marker
          id="webvowl-subclass-arrow-selected"
          viewBox="0 0 14 14"
          refX="12"
          refY="7"
          markerWidth="12"
          markerHeight="12"
          orient="auto-start-reverse"
          markerUnits="userSpaceOnUse"
        >
          <path
            d="M 1 2 L 12 7 L 1 12 Z"
            fill="var(--sapTile_Background, #ffffff)"
            stroke="var(--sapBrandColor, #0070f2)"
            strokeWidth="2"
            strokeLinejoin="round"
          />
        </marker>

        {/* owl:ObjectProperty filled arrowhead */}
        <marker
          id="webvowl-objprop-arrow"
          viewBox="0 0 12 12"
          refX="10.5"
          refY="6"
          markerWidth="10"
          markerHeight="10"
          orient="auto"
          markerUnits="userSpaceOnUse"
        >
          <path d="M 1 1.5 L 11 6 L 1 10.5 L 3.2 6 Z" fill="var(--ontology-edge-objprop, #0070f2)" />
        </marker>

        <marker
          id="webvowl-objprop-arrow-selected"
          viewBox="0 0 12 12"
          refX="10.5"
          refY="6"
          markerWidth="11"
          markerHeight="11"
          orient="auto"
          markerUnits="userSpaceOnUse"
        >
          <path d="M 1 1.5 L 11 6 L 1 10.5 L 3.2 6 Z" fill="var(--sapActiveColor, #0040b0)" />
        </marker>

        {/* Symmetric ObjectProperty reverse arrowhead */}
        <marker
          id="webvowl-objprop-arrow-start"
          viewBox="0 0 12 12"
          refX="1.5"
          refY="6"
          markerWidth="10"
          markerHeight="10"
          orient="auto"
          markerUnits="userSpaceOnUse"
        >
          <path d="M 11 1.5 L 1 6 L 11 10.5 L 8.8 6 Z" fill="var(--ontology-edge-objprop, #0070f2)" />
        </marker>
      </defs>
    </svg>
  );
}
