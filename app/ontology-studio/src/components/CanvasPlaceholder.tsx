import { useMemo } from 'react';
import { Tag } from '@ui5/webcomponents-react/Tag';
import { Text } from '@ui5/webcomponents-react/Text';
import { Title } from '@ui5/webcomponents-react/Title';
import { compactIri } from '@tutorials/ontology/constants.js';
import { useOntologyStore, parseLensViewport } from '../store/useOntologyStore';
import { findSubjectLine } from '../editor/turtle-language';

export default function CanvasPlaceholder() {
  const workspace = useOntologyStore((s) => s.workspace);
  const diagrams = useOntologyStore((s) => s.diagrams);
  const activeLensKey = useOntologyStore((s) => s.activeLensKey);
  const classes = useOntologyStore((s) => s.classes);
  const objectProperties = useOntologyStore((s) => s.objectProperties);
  const datatypeProperties = useOntologyStore((s) => s.datatypeProperties);
  const stats = useOntologyStore((s) => s.stats);
  const diagnostics = useOntologyStore((s) => s.diagnostics);
  const prefixes = useOntologyStore((s) => s.prefixes);
  const turtleSource = useOntologyStore((s) => s.turtleSource);
  const selectLens = useOntologyStore((s) => s.selectLens);
  const requestRevealLine = useOntologyStore((s) => s.requestRevealLine);

  const activeDiagram = useMemo(
    () => diagrams.find((d) => d.lensKey === activeLensKey) || diagrams[0],
    [diagrams, activeLensKey]
  );

  const visibleIris = useMemo(() => {
    const vp = parseLensViewport(activeDiagram);
    return Array.isArray(vp.visibleIris) && vp.visibleIris.length > 0
      ? new Set(vp.visibleIris)
      : null;
  }, [activeDiagram]);

  const lensClasses = useMemo(() => {
    if (!visibleIris) return classes;
    const filtered = classes.filter((c) => visibleIris.has(c.iri));
    return filtered.length > 0 ? filtered : classes;
  }, [classes, visibleIris]);

  const lensObjectProperties = useMemo(() => {
    if (!visibleIris) return objectProperties;
    return objectProperties.filter(
      (p) =>
        p.domains.some((d) => visibleIris.has(d)) ||
        p.ranges.some((r) => visibleIris.has(r))
    );
  }, [objectProperties, visibleIris]);

  const handleJumpToSubject = (curie: string, iri: string) => {
    const line = findSubjectLine(turtleSource, curie, iri);
    requestRevealLine(line, 1);
  };

  return (
    <section className="canvas-pane" aria-label="Visual Ontology Canvas Preview">
      <div className="pane-header">
        <div className="pane-header-title">
          <span className="pane-title-text">Visual Canvas</span>
          <Tag design="Information" colorScheme="6">
            {activeDiagram ? activeDiagram.name : activeLensKey}
          </Tag>
        </div>
        <div className="pane-header-meta">
          <span className="canvas-roadmap-pill">
            Interactive @xyflow/react Canvas arrives in PR 3
          </span>
        </div>
      </div>

      <div className="canvas-body">
        <div className="canvas-lens-banner">
          <div className="canvas-lens-copy">
            <Title level="H4">
              {activeDiagram?.name || workspace?.title || 'Knowledge Graph Ontology'}
            </Title>
            <Text className="canvas-lens-desc">
              {activeDiagram?.description ||
                workspace?.description ||
                'Canonical OWL 2 + SHACL ontology for developers.sap.com.'}
            </Text>
          </div>
          {diagrams.length > 0 && (
            <div className="lens-chips" role="tablist" aria-label="Curated Diagram Lenses">
              {diagrams.map((d) => (
                <button
                  key={d.lensKey}
                  type="button"
                  role="tab"
                  aria-selected={d.lensKey === activeLensKey}
                  className={`lens-chip ${d.lensKey === activeLensKey ? 'lens-chip-active' : ''}`}
                  onClick={() => selectLens(d.lensKey)}
                >
                  {d.lensKey}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="kpi-grid" aria-label="Parsed Ontology Statistics">
          <div className="kpi-card">
            <span className="kpi-value">{stats.classCount}</span>
            <span className="kpi-label">OWL Classes</span>
          </div>
          <div className="kpi-card">
            <span className="kpi-value">{stats.objectPropertyCount}</span>
            <span className="kpi-label">Object Properties</span>
          </div>
          <div className="kpi-card">
            <span className="kpi-value">{stats.datatypePropertyCount}</span>
            <span className="kpi-label">Datatype Properties</span>
          </div>
          <div className="kpi-card">
            <span className="kpi-value">{stats.tripleCount}</span>
            <span className="kpi-label">RDF Triples</span>
          </div>
          <div className="kpi-card">
            <span
              className={`kpi-value ${
                diagnostics.errors.length > 0 ? 'kpi-error' : 'kpi-ok'
              }`}
            >
              {diagnostics.errors.length === 0 ? 'Valid' : `${diagnostics.errors.length} Err`}
            </span>
            <span className="kpi-label">
              {diagnostics.warnings.length} warn · {diagnostics.infos.length} info
            </span>
          </div>
        </div>

        <div className="canvas-section">
          <div className="canvas-section-head">
            <Title level="H5">
              Classes in Lens ({lensClasses.length} of {classes.length})
            </Title>
            <span className="canvas-section-hint">Click any class to jump to its Turtle block</span>
          </div>

          <div className="class-preview-grid">
            {lensClasses.map((cls) => (
              <button
                key={cls.iri}
                type="button"
                className={`class-preview-card ${cls.isAbstract ? 'class-card-abstract' : ''}`}
                onClick={() => handleJumpToSubject(cls.curie, cls.iri)}
              >
                <div className="class-card-top">
                  <span className="class-card-curie">{cls.curie}</span>
                  <div className="class-card-badges">
                    {cls.isAbstract && <span className="mini-badge mini-badge-abstract">abstract</span>}
                    {cls.isNodeShape && <span className="mini-badge mini-badge-shacl">SHACL</span>}
                  </div>
                </div>
                <div className="class-card-label">{cls.label}</div>
                {cls.superClasses.length > 0 && (
                  <div className="class-card-super">
                    ◁ {cls.superClasses.map((s) => compactIri(s, prefixes)).join(', ')}
                  </div>
                )}
                {cls.properties.length > 0 && (
                  <div className="class-card-props">
                    {cls.properties.slice(0, 4).map((prop) => {
                      const card =
                        prop.minCount !== null || prop.maxCount !== null
                          ? `[${prop.minCount ?? 0}..${prop.maxCount ?? '*'}]`
                          : '';
                      return (
                        <div key={prop.path} className="class-prop-row">
                          <span className="class-prop-name">{prop.pathCurie}</span>
                          <span className="class-prop-meta">
                            {prop.datatypeCurie || ''} {card}
                          </span>
                        </div>
                      );
                    })}
                    {cls.properties.length > 4 && (
                      <div className="class-prop-more">+{cls.properties.length - 4} more properties</div>
                    )}
                  </div>
                )}
              </button>
            ))}
          </div>
        </div>

        {lensObjectProperties.length > 0 && (
          <div className="canvas-section">
            <div className="canvas-section-head">
              <Title level="H5">
                Object Properties in Lens ({lensObjectProperties.length} of{' '}
                {objectProperties.length})
              </Title>
              <span className="canvas-section-hint">
                {datatypeProperties.length} datatype properties total
              </span>
            </div>
            <div className="edge-preview-list">
              {lensObjectProperties.map((prop) => (
                <button
                  key={prop.iri}
                  type="button"
                  className="edge-preview-row"
                  onClick={() => handleJumpToSubject(prop.curie, prop.iri)}
                >
                  <span className="edge-curie">{prop.curie}</span>
                  <span className="edge-signature">
                    {prop.domains.map((d) => compactIri(d, prefixes)).join(' | ') || '*'} →{' '}
                    {prop.ranges.map((r) => compactIri(r, prefixes)).join(' | ') || '*'}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
