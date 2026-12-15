import { useEffect, useMemo, useState } from 'react';
import { Button } from '@ui5/webcomponents-react/Button';
import { CheckBox } from '@ui5/webcomponents-react/CheckBox';
import { Icon } from '@ui5/webcomponents-react/Icon';
import { Input } from '@ui5/webcomponents-react/Input';
import { Label } from '@ui5/webcomponents-react/Label';
import { MessageStrip } from '@ui5/webcomponents-react/MessageStrip';
import { Option } from '@ui5/webcomponents-react/Option';
import { Select } from '@ui5/webcomponents-react/Select';
import { Tag } from '@ui5/webcomponents-react/Tag';
import { TextArea } from '@ui5/webcomponents-react/TextArea';
import copyIcon from '@ui5/webcomponents-icons/dist/copy.js';
import sourceCodeIcon from '@ui5/webcomponents-icons/dist/source-code.js';
import tableViewIcon from '@ui5/webcomponents-icons/dist/table-view.js';
import databaseIcon from '@ui5/webcomponents-icons/dist/database.js';
import commandLineIcon from '@ui5/webcomponents-icons/dist/command-line-interfaces.js';
import deleteIcon from '@ui5/webcomponents-icons/dist/delete.js';
import addIcon from '@ui5/webcomponents-icons/dist/add.js';
import editIcon from '@ui5/webcomponents-icons/dist/edit.js';
import declineIcon from '@ui5/webcomponents-icons/dist/decline.js';
import errorIcon from '@ui5/webcomponents-icons/dist/error.js';
import alertIcon from '@ui5/webcomponents-icons/dist/alert.js';
import infoIcon from '@ui5/webcomponents-icons/dist/message-information.js';
import { IRI_RE, compactIri, expandIri } from '@tutorials/ontology/constants.js';
import {
  getInheritedProperties,
  type OntologyClassInfo,
} from '@tutorials/ontology/rdf-model.js';
import { useOntologyStore } from '../../store/useOntologyStore';
import { findSubjectLine } from '../../editor/turtle-language';
import { generateClassSparqlQuery } from '../../lib/sparql-presets';
import { formatCardinality } from '../canvas/OntologyClassCard';
import PropertyShaclEditor from './PropertyShaclEditor';

export interface ClassInspectorPanelProps {
  cls: OntologyClassInfo;
  readOnly: boolean;
  onOpenSampleInstances: (classIri: string) => void;
  onOpenHanaMappings: (classIri: string) => void;
}

interface AxiomRowProps {
  title: string;
  predicateLabel: string;
  items: string[];
  candidates: OntologyClassInfo[];
  prefixes: Record<string, string>;
  readOnly: boolean;
  testIdPrefix: string;
  onSelectTarget: (iri: string) => void;
  onAdd: (iri: string) => boolean;
  onRemove: (iri: string) => boolean;
}

function AxiomPickerSection({
  title,
  predicateLabel,
  items,
  candidates,
  prefixes,
  readOnly,
  testIdPrefix,
  onSelectTarget,
  onAdd,
  onRemove,
}: AxiomRowProps) {
  const [selectedCandidate, setSelectedCandidate] = useState('');
  const [customIri, setCustomIri] = useState('');
  const [iriError, setIriError] = useState<string | null>(null);

  useEffect(() => {
    setSelectedCandidate('');
    setCustomIri('');
    setIriError(null);
  }, [items.length]);

  const handleAdd = () => {
    if (readOnly) return;
    setIriError(null);
    const raw =
      selectedCandidate === '__custom__'
        ? customIri.trim()
        : selectedCandidate || candidates[0]?.iri || '';
    if (!raw) {
      setIriError('Select a class or enter a valid CURIE / http(s):// IRI.');
      return;
    }
    const expanded = expandIri(raw, prefixes);
    if (!expanded || !IRI_RE.test(expanded)) {
      setIriError(`Invalid IRI or undeclared prefix: "${raw}".`);
      return;
    }
    if (items.includes(expanded)) {
      setIriError(`${compactIri(expanded, prefixes)} is already listed.`);
      return;
    }
    const ok = onAdd(expanded);
    if (ok) {
      setSelectedCandidate('');
      setCustomIri('');
    }
  };

  return (
    <div className="inspector-axiom-group" data-testid={`${testIdPrefix}-group`}>
      <div className="inspector-axiom-header">
        <span className="inspector-axiom-title">{title}</span>
        <code className="inspector-axiom-pred">{predicateLabel}</code>
      </div>

      <div className="inspector-chip-list">
        {items.length === 0 ? (
          <span className="inspector-muted">None</span>
        ) : (
          items.map((iri) => {
            const curie = compactIri(iri, prefixes);
            return (
              <span key={iri} className="inspector-axiom-chip">
                <button
                  type="button"
                  className="inspector-chip-link"
                  title={`Inspect ${iri}`}
                  onClick={() => onSelectTarget(iri)}
                >
                  {curie}
                </button>
                {!readOnly && (
                  <button
                    type="button"
                    className="inspector-chip-remove"
                    aria-label={`Remove ${predicateLabel} ${curie}`}
                    data-testid={`remove-${testIdPrefix}-${curie}`}
                    onClick={() => onRemove(iri)}
                  >
                    <Icon name={declineIcon} />
                  </button>
                )}
              </span>
            );
          })
        )}
      </div>

      {!readOnly && (
        <div className="inspector-picker-row">
          <Select
            aria-label={`Add ${predicateLabel}`}
            className="inspector-picker-select"
            data-testid={`select-${testIdPrefix}`}
            onChange={(e) => setSelectedCandidate(e.detail.selectedOption?.dataset.iri || '')}
          >
            {candidates.map((c) => (
              <Option
                key={c.iri}
                data-iri={c.iri}
                selected={
                  selectedCandidate
                    ? c.iri === selectedCandidate
                    : c.iri === candidates[0]?.iri
                }
              >
                {c.curie} — {c.label}
              </Option>
            ))}
            <Option data-iri="__custom__" selected={selectedCandidate === '__custom__'}>
              Custom IRI / CURIE…
            </Option>
          </Select>
          <Button
            design="Default"
            icon={addIcon}
            aria-label={`Add ${predicateLabel}`}
            data-testid={`add-${testIdPrefix}-btn`}
            onClick={handleAdd}
          >
            Add
          </Button>
        </div>
      )}

      {!readOnly && selectedCandidate === '__custom__' && (
        <Input
          value={customIri}
          placeholder="skos:Concept or https://…"
          aria-label={`Custom ${predicateLabel} IRI`}
          data-testid={`custom-${testIdPrefix}-input`}
          onInput={(e) => {
            setIriError(null);
            setCustomIri(e.target.value);
          }}
        />
      )}

      {iriError && (
        <MessageStrip design="Negative" hideCloseButton data-testid={`${testIdPrefix}-error`}>
          {iriError}
        </MessageStrip>
      )}
    </div>
  );
}

export default function ClassInspectorPanel({
  cls,
  readOnly,
  onOpenSampleInstances,
  onOpenHanaMappings,
}: ClassInspectorPanelProps) {
  const quadStore = useOntologyStore((s) => s.quadStore);
  const classes = useOntologyStore((s) => s.classes);
  const objectProperties = useOntologyStore((s) => s.objectProperties);
  const datatypeProperties = useOntologyStore((s) => s.datatypeProperties);
  const prefixes = useOntologyStore((s) => s.prefixes);
  const diagnostics = useOntologyStore((s) => s.diagnostics);
  const tableMappings = useOntologyStore((s) => s.tableMappings);
  const applyCommand = useOntologyStore((s) => s.applyCommand);
  const setSelectedIri = useOntologyStore((s) => s.setSelectedIri);
  const requestFocusIri = useOntologyStore((s) => s.requestFocusIri);
  const requestRevealLine = useOntologyStore((s) => s.requestRevealLine);
  const requestSparqlQuery = useOntologyStore((s) => s.requestSparqlQuery);

  const [label, setLabel] = useState(cls.label);
  const [comment, setComment] = useState(cls.comment);
  const [showInherited, setShowInherited] = useState(false);
  const [editingPropPath, setEditingPropPath] = useState<string | null>(null);
  const [addingProperty, setAddingProperty] = useState(false);
  const [copiedIri, setCopiedIri] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    setLabel(cls.label);
    setComment(cls.comment);
    setEditingPropPath(null);
    setAddingProperty(false);
    setConfirmDelete(false);
  }, [cls.iri, cls.label, cls.comment]);

  const inheritedProps = useMemo(
    () => getInheritedProperties(quadStore, cls.iri, prefixes).inherited,
    [quadStore, cls.iri, prefixes]
  );

  // Include symmetric reverse axioms for equivalentClass and disjointWith
  const effectiveEquivalents = useMemo(() => {
    const set = new Set(cls.equivalentClasses);
    for (const other of classes) {
      if (other.iri !== cls.iri && other.equivalentClasses.includes(cls.iri)) {
        set.add(other.iri);
      }
    }
    return [...set].sort();
  }, [classes, cls.iri, cls.equivalentClasses]);

  const effectiveDisjoints = useMemo(() => {
    const set = new Set(cls.disjointClasses);
    for (const other of classes) {
      if (other.iri !== cls.iri && other.disjointClasses.includes(cls.iri)) {
        set.add(other.iri);
      }
    }
    return [...set].sort();
  }, [classes, cls.iri, cls.disjointClasses]);

  const mappingCount = useMemo(
    () => tableMappings.filter((m) => m.subjectClassIri === cls.iri).length,
    [tableMappings, cls.iri]
  );

  const outgoingRelations = useMemo(
    () => objectProperties.filter((p) => p.domains.includes(cls.iri)),
    [objectProperties, cls.iri]
  );

  const incomingRelations = useMemo(
    () => objectProperties.filter((p) => p.ranges.includes(cls.iri)),
    [objectProperties, cls.iri]
  );

  const classDiagnostics = useMemo(
    () =>
      [...diagnostics.errors, ...diagnostics.warnings, ...diagnostics.infos].filter(
        (d) => d.subjectIri === cls.iri
      ),
    [diagnostics, cls.iri]
  );

  const datatypeByIri = useMemo(
    () => new Map(datatypeProperties.map((dp) => [dp.iri, dp])),
    [datatypeProperties]
  );

  const annotationsDirty = label !== cls.label || comment !== cls.comment;

  const handleCopyIri = async () => {
    try {
      await navigator.clipboard?.writeText(cls.iri);
      setCopiedIri(true);
      window.setTimeout(() => setCopiedIri(false), 1600);
    } catch {
      // Clipboard API unavailable
    }
  };

  const handleJumpToTurtle = () => {
    const line = findSubjectLine(useOntologyStore.getState().turtleSource, cls.curie, cls.iri);
    requestRevealLine(line, 1);
  };

  const handleSaveAnnotations = () => {
    if (readOnly || !annotationsDirty) return;
    applyCommand({
      type: 'UPDATE_ANNOTATIONS',
      iri: cls.iri,
      label: label.trim(),
      comment: comment.trim(),
    });
  };

  const handleToggleAbstract = (checked: boolean) => {
    if (readOnly) return;
    applyCommand({
      type: 'UPDATE_ANNOTATIONS',
      iri: cls.iri,
      isAbstract: checked,
    });
  };

  const handleDeleteClass = () => {
    if (readOnly) return;
    applyCommand({
      type: 'DELETE_CLASS',
      iri: cls.iri,
    });
    setConfirmDelete(false);
  };

  const otherClasses = useMemo(
    () => classes.filter((c) => c.iri !== cls.iri),
    [classes, cls.iri]
  );

  return (
    <div className="inspector-body" data-testid="class-inspector">
      {/* Header */}
      <div className="inspector-entity-header">
        <div className="inspector-entity-title-row">
          <span
            className={`inspector-entity-curie ${cls.isAbstract ? 'inspector-curie-abstract' : ''}`}
            data-testid="inspector-curie"
          >
            {cls.curie}
          </span>
          <div className="inspector-entity-badges">
            {cls.isAbstract && (
              <Tag design="Neutral" colorScheme="10">
                abstract
              </Tag>
            )}
            {cls.isExternal && (
              <Tag design="Neutral" colorScheme="9">
                external
              </Tag>
            )}
            {cls.isNodeShape && (
              <Tag design="Information" colorScheme="6">
                SHACL
              </Tag>
            )}
          </div>
        </div>

        <div className="inspector-iri-row">
          <code className="inspector-iri-text" title={cls.iri}>
            {cls.iri}
          </code>
          <Button
            design="Transparent"
            icon={copyIcon}
            tooltip={copiedIri ? 'Copied full IRI' : 'Copy full IRI'}
            aria-label="Copy full IRI"
            onClick={() => void handleCopyIri()}
          >
            {copiedIri ? 'Copied' : ''}
          </Button>
        </div>

        <div className="inspector-quick-actions">
          <Button
            design="Default"
            icon={sourceCodeIcon}
            onClick={handleJumpToTurtle}
            data-testid="inspector-jump-turtle-btn"
          >
            Turtle
          </Button>
          <Button
            design="Emphasized"
            icon={tableViewIcon}
            onClick={() => onOpenSampleInstances(cls.iri)}
            data-testid="inspector-preview-instances-btn"
          >
            Preview Instances
          </Button>
          <Button
            design="Default"
            icon={databaseIcon}
            onClick={() => onOpenHanaMappings(cls.iri)}
            data-testid="inspector-hana-mapping-btn"
          >
            HANA Mapping ({mappingCount})
          </Button>
          <Button
            design="Default"
            icon={commandLineIcon}
            onClick={() =>
              requestSparqlQuery(generateClassSparqlQuery(cls.iri, prefixes), cls.curie)
            }
            data-testid="inspector-sparql-btn"
          >
            Query in SPARQL
          </Button>
          {!readOnly && !confirmDelete && (
            <Button
              design="Negative"
              icon={deleteIcon}
              tooltip={`Delete ${cls.curie}`}
              aria-label={`Delete class ${cls.curie}`}
              onClick={() => setConfirmDelete(true)}
              data-testid="inspector-delete-class-btn"
            >
              Delete
            </Button>
          )}
        </div>

        {confirmDelete && !readOnly && (
          <div className="inspector-confirm-box" data-testid="delete-class-confirm">
            <span className="inspector-confirm-text">
              Delete <code>{cls.curie}</code> and all referencing triples?
            </span>
            <div className="inspector-confirm-row">
              <Button
                design="Negative"
                onClick={handleDeleteClass}
                data-testid="confirm-delete-class-btn"
              >
                Confirm Delete
              </Button>
              <Button design="Transparent" onClick={() => setConfirmDelete(false)}>
                Cancel
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Annotations */}
      <section className="inspector-section" aria-label="Class Annotations">
        <div className="inspector-section-header">
          <span>Annotations</span>
        </div>

        <div className="inspector-field">
          <Label for="class-label-input">rdfs:label</Label>
          <Input
            id="class-label-input"
            value={label}
            disabled={readOnly}
            aria-label="Class label"
            onInput={(e) => setLabel(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSaveAnnotations();
            }}
          />
        </div>

        <div className="inspector-field">
          <Label for="class-comment-input">rdfs:comment</Label>
          <TextArea
            id="class-comment-input"
            rows={2}
            value={comment}
            disabled={readOnly}
            aria-label="Class comment"
            onInput={(e) => setComment(e.target.value)}
          />
        </div>

        <CheckBox
          text="Abstract Class (kg:isAbstract)"
          checked={cls.isAbstract}
          disabled={readOnly}
          data-testid="class-abstract-checkbox"
          onChange={(e) => handleToggleAbstract(Boolean(e.target.checked))}
        />

        {!readOnly && (
          <div className="inspector-inline-actions">
            <Button
              design="Emphasized"
              disabled={!annotationsDirty}
              onClick={handleSaveAnnotations}
              data-testid="save-class-annotations-btn"
            >
              Apply Annotations
            </Button>
          </div>
        )}
      </section>

      {/* Class Axioms */}
      <section className="inspector-section" aria-label="Class Axioms">
        <div className="inspector-section-header">
          <span>Class Axioms</span>
        </div>

        <AxiomPickerSection
          title="Superclasses"
          predicateLabel="rdfs:subClassOf"
          items={cls.superClasses}
          candidates={otherClasses.filter((c) => !cls.superClasses.includes(c.iri))}
          prefixes={prefixes}
          readOnly={readOnly}
          testIdPrefix="subclass"
          onSelectTarget={(iri) => requestFocusIri(iri)}
          onAdd={(supIri) =>
            applyCommand({
              type: 'ADD_SUBCLASS',
              classIri: cls.iri,
              superClassIri: supIri,
            })
          }
          onRemove={(supIri) =>
            applyCommand({
              type: 'REMOVE_SUBCLASS',
              classIri: cls.iri,
              superClassIri: supIri,
            })
          }
        />

        <AxiomPickerSection
          title="Equivalent Classes"
          predicateLabel="owl:equivalentClass"
          items={effectiveEquivalents}
          candidates={otherClasses.filter((c) => !effectiveEquivalents.includes(c.iri))}
          prefixes={prefixes}
          readOnly={readOnly}
          testIdPrefix="equivalent"
          onSelectTarget={(iri) => requestFocusIri(iri)}
          onAdd={(eqIri) =>
            applyCommand({
              type: 'ADD_EQUIVALENT_CLASS',
              classIri: cls.iri,
              equivalentClassIri: eqIri,
            })
          }
          onRemove={(eqIri) =>
            applyCommand({
              type: 'REMOVE_EQUIVALENT_CLASS',
              classIri: cls.iri,
              equivalentClassIri: eqIri,
            })
          }
        />

        <AxiomPickerSection
          title="Disjoint Classes"
          predicateLabel="owl:disjointWith"
          items={effectiveDisjoints}
          candidates={otherClasses.filter((c) => !effectiveDisjoints.includes(c.iri))}
          prefixes={prefixes}
          readOnly={readOnly}
          testIdPrefix="disjoint"
          onSelectTarget={(iri) => requestFocusIri(iri)}
          onAdd={(djIri) =>
            applyCommand({
              type: 'ADD_DISJOINT_CLASS',
              classIri: cls.iri,
              disjointClassIri: djIri,
            })
          }
          onRemove={(djIri) =>
            applyCommand({
              type: 'REMOVE_DISJOINT_CLASS',
              classIri: cls.iri,
              disjointClassIri: djIri,
            })
          }
        />
      </section>

      {/* Properties & SHACL Constraints */}
      <section className="inspector-section" aria-label="Properties and SHACL Constraints">
        <div className="inspector-section-header">
          <span>Properties &amp; SHACL</span>
          <div className="inspector-section-controls">
            {inheritedProps.length > 0 && (
              <button
                type="button"
                className={`inspector-mini-toggle ${
                  showInherited ? 'inspector-mini-toggle-active' : ''
                }`}
                aria-pressed={showInherited}
                data-testid="inspector-toggle-inherited"
                onClick={() => setShowInherited((v) => !v)}
              >
                {showInherited ? 'Hide' : 'Show'} Inherited ({inheritedProps.length})
              </button>
            )}
            {!readOnly && (
              <Button
                design="Default"
                icon={addIcon}
                onClick={() => {
                  setEditingPropPath(null);
                  setAddingProperty((v) => !v);
                }}
                data-testid="inspector-add-property-btn"
              >
                Add Property
              </Button>
            )}
          </div>
        </div>

        {addingProperty && !readOnly && (
          <PropertyShaclEditor
            classIri={cls.iri}
            mode="create"
            readOnly={readOnly}
            onDone={() => setAddingProperty(false)}
          />
        )}

        <div className="inspector-prop-list">
          {cls.properties.length === 0 && (!showInherited || inheritedProps.length === 0) ? (
            <span className="inspector-muted">
              No own datatype/SHACL properties declared on {cls.curie}.
            </span>
          ) : (
            <>
              {cls.properties.map((prop) => {
                const card = formatCardinality(prop.minCount, prop.maxCount);
                const isEditing = editingPropPath === prop.path;
                return (
                  <div
                    key={prop.path}
                    className="inspector-prop-item"
                    data-testid={`inspector-prop-${prop.pathCurie}`}
                  >
                    <div className="inspector-prop-row">
                      <div className="inspector-prop-main">
                        <span className="inspector-prop-curie">{prop.pathCurie}</span>
                        {prop.label && prop.label !== prop.pathCurie && (
                          <span className="inspector-prop-label">{prop.label}</span>
                        )}
                      </div>
                      <div className="inspector-prop-meta">
                        {prop.datatypeCurie && (
                          <span className="inspector-meta-pill">{prop.datatypeCurie}</span>
                        )}
                        {card && <span className="inspector-meta-pill">{card}</span>}
                        {!readOnly && (
                          <Button
                            design="Transparent"
                            icon={editIcon}
                            tooltip={`Edit ${prop.pathCurie} SHACL constraints`}
                            aria-label={`Edit ${prop.pathCurie}`}
                            data-testid={`edit-prop-btn-${prop.pathCurie}`}
                            onClick={() => {
                              setAddingProperty(false);
                              setEditingPropPath(isEditing ? null : prop.path);
                            }}
                          />
                        )}
                      </div>
                    </div>

                    {(prop.pattern || prop.inValues.length > 0) && !isEditing && (
                      <div className="inspector-prop-constraints">
                        {prop.pattern && (
                          <span className="inspector-constraint-badge" title={`sh:pattern ${prop.pattern}`}>
                            /{prop.pattern}/
                          </span>
                        )}
                        {prop.inValues.length > 0 && (
                          <span
                            className="inspector-constraint-badge"
                            title={`sh:in (${prop.inValues.join(', ')})`}
                          >
                            in: {prop.inValues.slice(0, 3).join(', ')}
                            {prop.inValues.length > 3 ? ` +${prop.inValues.length - 3}` : ''}
                          </span>
                        )}
                      </div>
                    )}

                    {isEditing && (
                      <PropertyShaclEditor
                        classIri={cls.iri}
                        mode="edit"
                        property={prop}
                        datatypeDef={datatypeByIri.get(prop.path)}
                        readOnly={readOnly}
                        onDone={() => setEditingPropPath(null)}
                      />
                    )}
                  </div>
                );
              })}

              {showInherited &&
                inheritedProps.map((prop) => {
                  const card = formatCardinality(prop.minCount, prop.maxCount);
                  return (
                    <div
                      key={`inh-${prop.path}`}
                      className="inspector-prop-item inspector-prop-inherited"
                      data-testid={`inspector-inherited-prop-${prop.pathCurie}`}
                    >
                      <div className="inspector-prop-row">
                        <div className="inspector-prop-main">
                          <span className="inspector-prop-curie">{prop.pathCurie}</span>
                          {prop.inheritedFrom && (
                            <button
                              type="button"
                              className="inspector-inherited-from"
                              onClick={() => requestFocusIri(prop.inheritedFrom!)}
                            >
                              from {prop.inheritedFromCurie}
                            </button>
                          )}
                        </div>
                        <div className="inspector-prop-meta">
                          {prop.datatypeCurie && (
                            <span className="inspector-meta-pill">{prop.datatypeCurie}</span>
                          )}
                          {card && <span className="inspector-meta-pill">{card}</span>}
                        </div>
                      </div>
                    </div>
                  );
                })}
            </>
          )}
        </div>
      </section>

      {/* Connected Object Properties */}
      <section className="inspector-section" aria-label="Connected Object Properties">
        <div className="inspector-section-header">
          <span>Object Relations</span>
          <span className="inspector-count-pill">
            {outgoingRelations.length + incomingRelations.length}
          </span>
        </div>

        {outgoingRelations.length === 0 && incomingRelations.length === 0 ? (
          <span className="inspector-muted">No owl:ObjectProperty edges attached.</span>
        ) : (
          <div className="inspector-relations-list">
            {outgoingRelations.map((rel) => (
              <button
                key={`out-${rel.iri}`}
                type="button"
                className="inspector-relation-row"
                data-testid={`inspect-rel-${rel.curie}`}
                onClick={() => setSelectedIri(rel.iri)}
              >
                <span className="inspector-rel-dir">OUT</span>
                <span className="inspector-rel-curie">{rel.curie}</span>
                <span className="inspector-rel-target">
                  → {rel.ranges.map((r) => compactIri(r, prefixes)).join(' | ') || 'owl:Thing'}
                </span>
              </button>
            ))}
            {incomingRelations.map((rel) => (
              <button
                key={`in-${rel.iri}`}
                type="button"
                className="inspector-relation-row"
                onClick={() => setSelectedIri(rel.iri)}
              >
                <span className="inspector-rel-dir inspector-rel-dir-in">IN</span>
                <span className="inspector-rel-curie">{rel.curie}</span>
                <span className="inspector-rel-target">
                  ← {rel.domains.map((d) => compactIri(d, prefixes)).join(' | ') || 'owl:Thing'}
                </span>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* Diagnostics */}
      {classDiagnostics.length > 0 && (
        <section className="inspector-section" aria-label="Class Diagnostics">
          <div className="inspector-section-header">
            <span>Diagnostics</span>
            <span className="inspector-count-pill">{classDiagnostics.length}</span>
          </div>
          <div className="inspector-diag-list">
            {classDiagnostics.map((d, idx) => (
              <button
                key={`${d.code}-${idx}`}
                type="button"
                className={`inspector-diag-item inspector-diag-${d.severity}`}
                onClick={() => requestRevealLine(d.line, d.column)}
              >
                <Icon
                  name={
                    d.severity === 'error'
                      ? errorIcon
                      : d.severity === 'warning'
                        ? alertIcon
                        : infoIcon
                  }
                />
                <div className="inspector-diag-content">
                  <span className="inspector-diag-code">{d.code}</span>
                  <span className="inspector-diag-msg">{d.message}</span>
                  {d.quickFix && <span className="inspector-diag-fix">Hint: {d.quickFix}</span>}
                </div>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
