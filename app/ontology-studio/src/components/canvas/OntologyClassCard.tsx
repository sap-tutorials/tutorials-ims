import { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { Icon } from '@ui5/webcomponents-react/Icon';
import pushpinOnIcon from '@ui5/webcomponents-icons/dist/pushpin-on.js';
import pushpinOffIcon from '@ui5/webcomponents-icons/dist/pushpin-off.js';
import navDownIcon from '@ui5/webcomponents-icons/dist/navigation-down-arrow.js';
import navRightIcon from '@ui5/webcomponents-icons/dist/navigation-right-arrow.js';
import sourceCodeIcon from '@ui5/webcomponents-icons/dist/source-code.js';
import commandLineIcon from '@ui5/webcomponents-icons/dist/command-line-interfaces.js';
import errorIcon from '@ui5/webcomponents-icons/dist/error.js';
import alertIcon from '@ui5/webcomponents-icons/dist/alert.js';
import type { ClassPropertyInfo } from '@tutorials/ontology/rdf-model.js';
import type { OntologyClassNode } from '../../lib/graph-projection';
import { useOntologyStore } from '../../store/useOntologyStore';
import { findSubjectLine } from '../../editor/turtle-language';
import { generateClassSparqlQuery } from '../../lib/sparql-presets';

export function formatCardinality(
  minCount: number | null | undefined,
  maxCount: number | null | undefined
): string {
  if (minCount === null || minCount === undefined) {
    if (maxCount === null || maxCount === undefined) return '';
    return `[0..${maxCount}]`;
  }
  const maxStr = maxCount === null || maxCount === undefined ? '*' : String(maxCount);
  return `[${minCount}..${maxStr}]`;
}

function PropertyRow({
  prop,
  isInherited,
}: {
  prop: ClassPropertyInfo;
  isInherited?: boolean;
}) {
  const card = formatCardinality(prop.minCount, prop.maxCount);
  const typeLabel = prop.datatypeCurie || prop.classCurie || '';
  const tooltipParts = [prop.pathCurie];
  if (prop.comment) tooltipParts.push(prop.comment);
  if (prop.pattern) tooltipParts.push(`sh:pattern ${prop.pattern}`);
  if (prop.inValues.length > 0) tooltipParts.push(`sh:in (${prop.inValues.join(', ')})`);

  return (
    <div
      className={`ont-card-prop-row ${isInherited ? 'ont-card-prop-inherited' : ''}`}
      title={tooltipParts.join(' — ')}
    >
      <div className="ont-card-prop-left">
        <span className="ont-card-prop-name">{prop.pathCurie}</span>
        {isInherited && prop.inheritedFromCurie && (
          <span className="ont-card-inherited-pill">from {prop.inheritedFromCurie}</span>
        )}
      </div>
      <div className="ont-card-prop-right">
        {typeLabel && <span className="ont-card-prop-type">{typeLabel}</span>}
        {card && <span className="ont-card-prop-card">{card}</span>}
      </div>
    </div>
  );
}

function OntologyClassCardInner({
  data,
  selected,
  positionAbsoluteX,
  positionAbsoluteY,
}: NodeProps<OntologyClassNode>) {
  const {
    classInfo: cls,
    pinned,
    collapsed,
    showInherited,
    inheritedProperties,
    errorCount,
    warningCount,
    nodeDiagnostics,
    hiddenNeighborCount,
    hiddenSubclassCount,
  } = data;

  const currentPos =
    Number.isFinite(positionAbsoluteX) && Number.isFinite(positionAbsoluteY)
      ? { x: Math.round(positionAbsoluteX), y: Math.round(positionAbsoluteY) }
      : undefined;

  const toggleNodePin = useOntologyStore((s) => s.toggleNodePin);
  const toggleNodeCollapsed = useOntologyStore((s) => s.toggleNodeCollapsed);
  const toggleNodeShowInherited = useOntologyStore((s) => s.toggleNodeShowInherited);
  const expandNeighbors = useOntologyStore((s) => s.expandNeighbors);
  const expandSubclasses = useOntologyStore((s) => s.expandSubclasses);
  const setSelectedIri = useOntologyStore((s) => s.setSelectedIri);
  const requestRevealLine = useOntologyStore((s) => s.requestRevealLine);
  const requestSparqlQuery = useOntologyStore((s) => s.requestSparqlQuery);

  const handleJumpToTurtle = (e: React.MouseEvent) => {
    e.stopPropagation();
    setSelectedIri(cls.iri);
    const turtle = useOntologyStore.getState().turtleSource;
    const line = findSubjectLine(turtle, cls.curie, cls.iri);
    requestRevealLine(line, 1);
  };

  const handleQueryInSparql = (e: React.MouseEvent) => {
    e.stopPropagation();
    const prefixes = useOntologyStore.getState().prefixes;
    requestSparqlQuery(generateClassSparqlQuery(cls.iri, prefixes), cls.curie);
  };

  const diagTooltip =
    nodeDiagnostics.length > 0
      ? nodeDiagnostics.map((d) => `[${d.severity.toUpperCase()}] ${d.code}: ${d.message}`).join('\n')
      : '';

  const cardClasses = [
    'ont-class-card',
    cls.isAbstract ? 'ont-class-card-abstract' : '',
    cls.isExternal ? 'ont-class-card-external' : '',
    selected ? 'ont-class-card-selected' : '',
    pinned ? 'ont-class-card-pinned' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const hasSuperClasses = cls.superClasses.length > 0 || showInherited;

  return (
    <div
      className={cardClasses}
      data-testid={`class-card-${cls.curie}`}
      data-iri={cls.iri}
    >
      {/* 4 directional handles supporting Loose handle-drag edge creation & self-loops */}
      <Handle
        id="top"
        type="target"
        position={Position.Top}
        className="ont-handle"
        aria-label={`Connect top of ${cls.curie}`}
      />
      <Handle
        id="right"
        type="source"
        position={Position.Right}
        className="ont-handle"
        aria-label={`Connect right of ${cls.curie}`}
      />
      <Handle
        id="bottom"
        type="source"
        position={Position.Bottom}
        className="ont-handle"
        aria-label={`Connect bottom of ${cls.curie}`}
      />
      <Handle
        id="left"
        type="target"
        position={Position.Left}
        className="ont-handle"
        aria-label={`Connect left of ${cls.curie}`}
      />

      {/* Card Header */}
      <div className="ont-card-header">
        <div className="ont-card-header-top">
          <span
            className={`ont-card-curie ${cls.isAbstract ? 'ont-card-curie-abstract' : ''}`}
            title={cls.iri}
          >
            {cls.curie}
          </span>
          <div className="ont-card-actions nodrag nopan">
            <button
              type="button"
              className={`ont-card-icon-btn ${pinned ? 'ont-card-icon-btn-active' : ''}`}
              title={pinned ? 'Unpin node position' : 'Pin node position'}
              aria-label={pinned ? `Unpin ${cls.curie}` : `Pin ${cls.curie}`}
              aria-pressed={pinned}
              onClick={(e) => {
                e.stopPropagation();
                toggleNodePin(cls.iri, currentPos);
              }}
            >
              <Icon name={pinned ? pushpinOnIcon : pushpinOffIcon} />
            </button>
            <button
              type="button"
              className="ont-card-icon-btn"
              title={collapsed ? 'Expand properties' : 'Collapse properties'}
              aria-label={collapsed ? `Expand ${cls.curie} properties` : `Collapse ${cls.curie} properties`}
              aria-expanded={!collapsed}
              onClick={(e) => {
                e.stopPropagation();
                toggleNodeCollapsed(cls.iri, currentPos);
              }}
            >
              <Icon name={collapsed ? navRightIcon : navDownIcon} />
            </button>
            <button
              type="button"
              className="ont-card-icon-btn"
              title="Jump to Turtle block in editor"
              aria-label={`Jump to ${cls.curie} in Turtle editor`}
              onClick={handleJumpToTurtle}
            >
              <Icon name={sourceCodeIcon} />
            </button>
            <button
              type="button"
              className="ont-card-icon-btn"
              title="Query instances in SPARQL Scratchpad"
              aria-label={`Query ${cls.curie} in SPARQL`}
              data-testid={`card-sparql-${cls.curie}`}
              onClick={handleQueryInSparql}
            >
              <Icon name={commandLineIcon} />
            </button>
          </div>
        </div>

        <div className="ont-card-header-sub">
          <span className="ont-card-label" title={cls.comment || cls.label}>
            {cls.label}
          </span>
          <div className="ont-card-badges">
            {cls.isAbstract && (
              <span className="ont-badge ont-badge-abstract" title="Abstract owl:Class">
                abstract
              </span>
            )}
            {cls.isExternal && (
              <span className="ont-badge ont-badge-external" title="External namespace IRI">
                external
              </span>
            )}
            {cls.isNodeShape && (
              <span className="ont-badge ont-badge-shacl" title="SHACL NodeShape">
                SHACL
              </span>
            )}
            {errorCount > 0 && (
              <span
                className="ont-badge ont-badge-error"
                title={diagTooltip}
                data-testid={`diag-error-${cls.curie}`}
              >
                <Icon name={errorIcon} className="ont-badge-icon" />
                {errorCount}
              </span>
            )}
            {warningCount > 0 && (
              <span
                className="ont-badge ont-badge-warning"
                title={diagTooltip}
                data-testid={`diag-warn-${cls.curie}`}
              >
                <Icon name={alertIcon} className="ont-badge-icon" />
                {warningCount}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Collapsible Inline Property Rows */}
      {!collapsed &&
        (cls.properties.length > 0 || (showInherited && inheritedProperties.length > 0)) && (
          <div className="ont-card-props" role="list" aria-label={`${cls.curie} properties`}>
            {cls.properties.map((prop) => (
              <PropertyRow key={`own::${prop.path}`} prop={prop} />
            ))}
            {showInherited &&
              inheritedProperties.map((prop) => (
                <PropertyRow
                  key={`inh::${prop.inheritedFrom || ''}::${prop.path}`}
                  prop={prop}
                  isInherited
                />
              ))}
          </div>
        )}

      {/* Footer: Show Inherited (when expanded) + Progressive Disclosure (always accessible, even when collapsed) */}
      {((!collapsed && hasSuperClasses) ||
        hiddenNeighborCount > 0 ||
        hiddenSubclassCount > 0) && (
        <div className="ont-card-footer nodrag nopan">
          {!collapsed && hasSuperClasses && (
            <button
              type="button"
              className={`ont-card-footer-btn ${showInherited ? 'ont-card-footer-btn-active' : ''}`}
              aria-pressed={showInherited}
              onClick={(e) => {
                e.stopPropagation();
                toggleNodeShowInherited(cls.iri, currentPos);
              }}
            >
              {showInherited
                ? `Hide Inherited (${inheritedProperties.length})`
                : 'Show Inherited'}
            </button>
          )}

          {hiddenNeighborCount > 0 && (
            <button
              type="button"
              className="ont-card-footer-btn"
              title="Expand 1-hop connected neighbor classes into current lens"
              onClick={(e) => {
                e.stopPropagation();
                expandNeighbors(cls.iri);
              }}
            >
              +{hiddenNeighborCount} Neighbors
            </button>
          )}

          {hiddenSubclassCount > 0 && (
            <button
              type="button"
              className="ont-card-footer-btn"
              title="Expand direct and transitive subclasses into current lens"
              onClick={(e) => {
                e.stopPropagation();
                expandSubclasses(cls.iri);
              }}
            >
              +{hiddenSubclassCount} Subclasses
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const OntologyClassCard = memo(OntologyClassCardInner);
export default OntologyClassCard;
