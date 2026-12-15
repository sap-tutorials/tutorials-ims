import { useMemo } from 'react';
import { Button } from '@ui5/webcomponents-react/Button';
import { MessageStrip } from '@ui5/webcomponents-react/MessageStrip';
import { Text } from '@ui5/webcomponents-react/Text';
import declineIcon from '@ui5/webcomponents-icons/dist/decline.js';
import databaseIcon from '@ui5/webcomponents-icons/dist/database.js';
import duplicateIcon from '@ui5/webcomponents-icons/dist/duplicate.js';
import { useOntologyStore } from '../../store/useOntologyStore';
import ClassInspectorPanel from './ClassInspectorPanel';
import ObjectPropertyInspectorPanel from './ObjectPropertyInspectorPanel';

export interface OntologyInspectorProps {
  onOpenSampleInstances: (classIri: string) => void;
  onOpenHanaMappings: (classIri: string | null) => void;
  onClose: () => void;
}

export default function OntologyInspector({
  onOpenSampleInstances,
  onOpenHanaMappings,
  onClose,
}: OntologyInspectorProps) {
  const selectedIri = useOntologyStore((s) => s.selectedIri);
  const classes = useOntologyStore((s) => s.classes);
  const objectProperties = useOntologyStore((s) => s.objectProperties);
  const tableMappings = useOntologyStore((s) => s.tableMappings);
  const mode = useOntologyStore((s) => s.mode);
  const isSaving = useOntologyStore((s) => s.isSaving);
  const parseError = useOntologyStore((s) => s.parseError);
  const forkToSandbox = useOntologyStore((s) => s.forkToSandbox);
  const requestFocusIri = useOntologyStore((s) => s.requestFocusIri);

  const selectedClass = useMemo(
    () => (selectedIri ? classes.find((c) => c.iri === selectedIri) || null : null),
    [classes, selectedIri]
  );

  const selectedObjectProp = useMemo(
    () =>
      !selectedClass && selectedIri
        ? objectProperties.find((p) => p.iri === selectedIri) || null
        : null,
    [selectedClass, objectProperties, selectedIri]
  );

  const readOnly = mode === 'public' || isSaving || Boolean(parseError);

  const quickPickClasses = useMemo(() => classes.slice(0, 6), [classes]);

  return (
    <aside
      className="inspector-pane"
      aria-label="Ontology Contextual Inspector"
      data-testid="ontology-inspector"
    >
      <div className="pane-header inspector-pane-header">
        <div className="pane-header-title">
          <span className="pane-title-text">Inspector</span>
          {selectedClass && <span className="inspector-kind-pill">Class</span>}
          {selectedObjectProp && <span className="inspector-kind-pill">ObjectProperty</span>}
        </div>
        <Button
          design="Transparent"
          icon={declineIcon}
          tooltip="Close Inspector panel"
          aria-label="Close Inspector"
          onClick={onClose}
        />
      </div>

      {parseError && (
        <div className="inspector-banner">
          <MessageStrip design="Negative" hideCloseButton>
            Turtle syntax error on line {parseError.line}. Fix the Turtle buffer before applying
            Inspector edits.
          </MessageStrip>
        </div>
      )}

      {!parseError && mode === 'public' && (
        <div className="inspector-banner">
          <MessageStrip design="Information" hideCloseButton>
            Read-only Public Viewer. Fork to Local Sandbox to edit classes, axioms, and SHACL
            constraints.
          </MessageStrip>
          <Button
            design="Emphasized"
            icon={duplicateIcon}
            className="inspector-banner-cta"
            onClick={() => void forkToSandbox()}
          >
            Fork to Sandbox
          </Button>
        </div>
      )}

      {selectedClass ? (
        <ClassInspectorPanel
          key={selectedClass.iri}
          cls={selectedClass}
          readOnly={readOnly}
          onOpenSampleInstances={onOpenSampleInstances}
          onOpenHanaMappings={(iri) => onOpenHanaMappings(iri)}
        />
      ) : selectedObjectProp ? (
        <ObjectPropertyInspectorPanel
          key={selectedObjectProp.iri}
          prop={selectedObjectProp}
          readOnly={readOnly}
        />
      ) : (
        <div className="inspector-empty-state" data-testid="inspector-empty-state">
          <div className="inspector-empty-title">No Entity Selected</div>
          <Text className="inspector-empty-desc">
            Click any <strong>Class Card</strong> or <strong>WebVOWL Edge</strong> on the Visual
            Canvas to inspect annotations, OWL axioms, SHACL constraints, live ABox sample
            instances, and SAP HANA relational mappings.
          </Text>

          {quickPickClasses.length > 0 && (
            <div className="inspector-quick-picks">
              <span className="inspector-quick-picks-label">Quick Inspect:</span>
              <div className="inspector-chip-list">
                {quickPickClasses.map((c) => (
                  <button
                    key={c.iri}
                    type="button"
                    className="inspector-quick-chip"
                    onClick={() => requestFocusIri(c.iri)}
                  >
                    {c.curie}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="inspector-empty-actions">
            <Button
              design="Default"
              icon={databaseIcon}
              onClick={() => onOpenHanaMappings(null)}
            >
              Browse All HANA Mappings ({tableMappings.length})
            </Button>
          </div>
        </div>
      )}
    </aside>
  );
}
