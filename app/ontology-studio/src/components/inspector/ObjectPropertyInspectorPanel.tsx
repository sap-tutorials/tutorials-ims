import { useEffect, useMemo, useState } from 'react';
import { Button } from '@ui5/webcomponents-react/Button';
import { CheckBox } from '@ui5/webcomponents-react/CheckBox';
import { Icon } from '@ui5/webcomponents-react/Icon';
import { Input } from '@ui5/webcomponents-react/Input';
import { Label } from '@ui5/webcomponents-react/Label';
import { Option } from '@ui5/webcomponents-react/Option';
import { Select } from '@ui5/webcomponents-react/Select';
import { Tag } from '@ui5/webcomponents-react/Tag';
import { TextArea } from '@ui5/webcomponents-react/TextArea';
import copyIcon from '@ui5/webcomponents-icons/dist/copy.js';
import sourceCodeIcon from '@ui5/webcomponents-icons/dist/source-code.js';
import deleteIcon from '@ui5/webcomponents-icons/dist/delete.js';
import addIcon from '@ui5/webcomponents-icons/dist/add.js';
import declineIcon from '@ui5/webcomponents-icons/dist/decline.js';
import errorIcon from '@ui5/webcomponents-icons/dist/error.js';
import alertIcon from '@ui5/webcomponents-icons/dist/alert.js';
import infoIcon from '@ui5/webcomponents-icons/dist/message-information.js';
import { compactIri, expandIri } from '@tutorials/ontology/constants.js';
import type { ObjectPropertyInfo } from '@tutorials/ontology/rdf-model.js';
import { useOntologyStore } from '../../store/useOntologyStore';
import { findSubjectLine } from '../../editor/turtle-language';

export interface ObjectPropertyInspectorPanelProps {
  prop: ObjectPropertyInfo;
  readOnly: boolean;
}

export default function ObjectPropertyInspectorPanel({
  prop,
  readOnly,
}: ObjectPropertyInspectorPanelProps) {
  const classes = useOntologyStore((s) => s.classes);
  const objectProperties = useOntologyStore((s) => s.objectProperties);
  const prefixes = useOntologyStore((s) => s.prefixes);
  const diagnostics = useOntologyStore((s) => s.diagnostics);
  const applyCommand = useOntologyStore((s) => s.applyCommand);
  const setSelectedIri = useOntologyStore((s) => s.setSelectedIri);
  const requestFocusIri = useOntologyStore((s) => s.requestFocusIri);
  const requestRevealLine = useOntologyStore((s) => s.requestRevealLine);

  const [label, setLabel] = useState(prop.label);
  const [comment, setComment] = useState(prop.comment);
  const [domainToAdd, setDomainToAdd] = useState('');
  const [rangeToAdd, setRangeToAdd] = useState('');
  const [customDomain, setCustomDomain] = useState('');
  const [customRange, setCustomRange] = useState('');
  const [copiedIri, setCopiedIri] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    setLabel(prop.label);
    setComment(prop.comment);
    setDomainToAdd('');
    setRangeToAdd('');
    setCustomDomain('');
    setCustomRange('');
    setConfirmDelete(false);
  }, [prop.iri, prop.label, prop.comment]);

  const availableDomainClasses = useMemo(
    () => classes.filter((c) => !prop.domains.includes(c.iri)),
    [classes, prop.domains]
  );

  const availableRangeClasses = useMemo(
    () => classes.filter((c) => !prop.ranges.includes(c.iri)),
    [classes, prop.ranges]
  );

  const otherObjectProperties = useMemo(
    () => objectProperties.filter((p) => p.iri !== prop.iri),
    [objectProperties, prop.iri]
  );

  const propDiagnostics = useMemo(
    () =>
      [...diagnostics.errors, ...diagnostics.warnings, ...diagnostics.infos].filter(
        (d) => d.subjectIri === prop.iri
      ),
    [diagnostics, prop.iri]
  );

  const annotationsDirty = label !== prop.label || comment !== prop.comment;

  const handleCopyIri = async () => {
    try {
      await navigator.clipboard?.writeText(prop.iri);
      setCopiedIri(true);
      window.setTimeout(() => setCopiedIri(false), 1600);
    } catch {
      // Clipboard API unavailable in restricted contexts
    }
  };

  const handleJumpToTurtle = () => {
    const line = findSubjectLine(useOntologyStore.getState().turtleSource, prop.curie, prop.iri);
    requestRevealLine(line, 1);
  };

  const handleSaveAnnotations = () => {
    if (readOnly || !annotationsDirty) return;
    applyCommand({
      type: 'UPSERT_OBJECT_PROPERTY',
      iri: prop.iri,
      label: label.trim(),
      comment: comment.trim(),
    });
  };

  const handleToggleTrait = (
    field: 'isSymmetric' | 'isTransitive' | 'isFunctional',
    checked: boolean
  ) => {
    if (readOnly) return;
    applyCommand({
      type: 'UPSERT_OBJECT_PROPERTY',
      iri: prop.iri,
      [field]: checked,
    });
  };

  const handleAddDomain = () => {
    if (readOnly) return;
    const raw = domainToAdd === '__custom__' ? customDomain.trim() : domainToAdd || availableDomainClasses[0]?.iri || '';
    if (!raw) return;
    const expanded = expandIri(raw, prefixes);
    if (!expanded || prop.domains.includes(expanded)) return;
    applyCommand({
      type: 'UPSERT_OBJECT_PROPERTY',
      iri: prop.iri,
      domainIris: [...prop.domains, expanded],
    });
    setDomainToAdd('');
    setCustomDomain('');
  };

  const handleRemoveDomain = (domainIri: string) => {
    if (readOnly) return;
    applyCommand({
      type: 'UPSERT_OBJECT_PROPERTY',
      iri: prop.iri,
      domainIris: prop.domains.filter((d) => d !== domainIri),
    });
  };

  const handleAddRange = () => {
    if (readOnly) return;
    const raw = rangeToAdd === '__custom__' ? customRange.trim() : rangeToAdd || availableRangeClasses[0]?.iri || '';
    if (!raw) return;
    const expanded = expandIri(raw, prefixes);
    if (!expanded || prop.ranges.includes(expanded)) return;
    applyCommand({
      type: 'UPSERT_OBJECT_PROPERTY',
      iri: prop.iri,
      rangeIris: [...prop.ranges, expanded],
    });
    setRangeToAdd('');
    setCustomRange('');
  };

  const handleRemoveRange = (rangeIri: string) => {
    if (readOnly) return;
    applyCommand({
      type: 'UPSERT_OBJECT_PROPERTY',
      iri: prop.iri,
      rangeIris: prop.ranges.filter((r) => r !== rangeIri),
    });
  };

  const handleSuperPropertyChange = (nextSuperIri: string) => {
    if (readOnly) return;
    applyCommand({
      type: 'UPSERT_OBJECT_PROPERTY',
      iri: prop.iri,
      superPropertyIri: nextSuperIri || null,
    });
  };

  const handleInverseOfChange = (nextInverseIri: string) => {
    if (readOnly) return;
    applyCommand({
      type: 'UPSERT_OBJECT_PROPERTY',
      iri: prop.iri,
      inverseOfIri: nextInverseIri || null,
    });
  };

  const handleDelete = () => {
    if (readOnly) return;
    applyCommand({
      type: 'DELETE_OBJECT_PROPERTY',
      iri: prop.iri,
    });
    setConfirmDelete(false);
  };

  const currentSuperProp = prop.superProperties[0] || '';

  return (
    <div className="inspector-body" data-testid="object-property-inspector">
      {/* Header */}
      <div className="inspector-entity-header">
        <div className="inspector-entity-title-row">
          <span className="inspector-entity-curie" data-testid="inspector-curie">
            {prop.curie}
          </span>
          <Tag design="Information" colorScheme="6">
            owl:ObjectProperty
          </Tag>
        </div>

        <div className="inspector-iri-row">
          <code className="inspector-iri-text" title={prop.iri}>
            {prop.iri}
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
            Jump to Turtle
          </Button>
          {!readOnly && !confirmDelete && (
            <Button
              design="Negative"
              icon={deleteIcon}
              onClick={() => setConfirmDelete(true)}
              data-testid="inspector-delete-objprop-btn"
            >
              Delete
            </Button>
          )}
        </div>

        {confirmDelete && !readOnly && (
          <div className="inspector-confirm-box">
            <span className="inspector-confirm-text">
              Delete <code>{prop.curie}</code> from the ontology?
            </span>
            <div className="inspector-confirm-row">
              <Button
                design="Negative"
                onClick={handleDelete}
                data-testid="confirm-delete-objprop-btn"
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
      <section className="inspector-section" aria-label="Property Annotations">
        <div className="inspector-section-header">
          <span>Annotations</span>
        </div>
        <div className="inspector-field">
          <Label for="objprop-label-input">rdfs:label</Label>
          <Input
            id="objprop-label-input"
            value={label}
            disabled={readOnly}
            aria-label="Object property label"
            onInput={(e) => setLabel(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSaveAnnotations();
            }}
          />
        </div>
        <div className="inspector-field">
          <Label for="objprop-comment-input">rdfs:comment</Label>
          <TextArea
            id="objprop-comment-input"
            rows={2}
            value={comment}
            disabled={readOnly}
            aria-label="Object property comment"
            onInput={(e) => setComment(e.target.value)}
          />
        </div>
        {!readOnly && (
          <div className="inspector-inline-actions">
            <Button
              design="Emphasized"
              disabled={!annotationsDirty}
              onClick={handleSaveAnnotations}
              data-testid="save-objprop-annotations-btn"
            >
              Apply Annotations
            </Button>
          </div>
        )}
      </section>

      {/* OWL Characteristics */}
      <section className="inspector-section" aria-label="OWL Characteristics">
        <div className="inspector-section-header">
          <span>OWL Characteristics</span>
        </div>
        <div className="inspector-checkbox-stack">
          <CheckBox
            text="owl:SymmetricProperty (A rel B ⇒ B rel A)"
            checked={prop.isSymmetric}
            disabled={readOnly}
            data-testid="objprop-symmetric-checkbox"
            onChange={(e) => handleToggleTrait('isSymmetric', Boolean(e.target.checked))}
          />
          <CheckBox
            text="owl:TransitiveProperty (A rel B ∧ B rel C ⇒ A rel C)"
            checked={prop.isTransitive}
            disabled={readOnly}
            data-testid="objprop-transitive-checkbox"
            onChange={(e) => handleToggleTrait('isTransitive', Boolean(e.target.checked))}
          />
          <CheckBox
            text="owl:FunctionalProperty (at most 1 target)"
            checked={prop.isFunctional}
            disabled={readOnly}
            data-testid="objprop-functional-checkbox"
            onChange={(e) => handleToggleTrait('isFunctional', Boolean(e.target.checked))}
          />
        </div>
      </section>

      {/* Domains */}
      <section className="inspector-section" aria-label="Domains (rdfs:domain)">
        <div className="inspector-section-header">
          <span>Domains (rdfs:domain)</span>
          <span className="inspector-count-pill">{prop.domains.length}</span>
        </div>
        <div className="inspector-chip-list">
          {prop.domains.length === 0 ? (
            <span className="inspector-muted">No domain declared (any owl:Thing)</span>
          ) : (
            prop.domains.map((dom) => (
              <span key={dom} className="inspector-axiom-chip">
                <button
                  type="button"
                  className="inspector-chip-link"
                  title={`Inspect ${dom}`}
                  onClick={() => requestFocusIri(dom)}
                >
                  {compactIri(dom, prefixes)}
                </button>
                {!readOnly && (
                  <button
                    type="button"
                    className="inspector-chip-remove"
                    aria-label={`Remove domain ${compactIri(dom, prefixes)}`}
                    onClick={() => handleRemoveDomain(dom)}
                  >
                    <Icon name={declineIcon} />
                  </button>
                )}
              </span>
            ))
          )}
        </div>
        {!readOnly && (
          <div className="inspector-picker-row">
            <Select
              aria-label="Add domain class"
              className="inspector-picker-select"
              onChange={(e) => setDomainToAdd(e.detail.selectedOption?.dataset.iri || '')}
            >
              {availableDomainClasses.map((c) => (
                <Option
                  key={c.iri}
                  data-iri={c.iri}
                  selected={domainToAdd ? c.iri === domainToAdd : c.iri === availableDomainClasses[0]?.iri}
                >
                  {c.curie} — {c.label}
                </Option>
              ))}
              <Option data-iri="__custom__" selected={domainToAdd === '__custom__'}>
                Custom IRI / CURIE…
              </Option>
            </Select>
            <Button
              design="Default"
              icon={addIcon}
              aria-label="Add domain"
              data-testid="add-domain-btn"
              onClick={handleAddDomain}
            >
              Add
            </Button>
          </div>
        )}
        {!readOnly && domainToAdd === '__custom__' && (
          <Input
            value={customDomain}
            placeholder="kg:CustomClass or https://…"
            aria-label="Custom domain IRI"
            onInput={(e) => setCustomDomain(e.target.value)}
          />
        )}
      </section>

      {/* Ranges */}
      <section className="inspector-section" aria-label="Ranges (rdfs:range)">
        <div className="inspector-section-header">
          <span>Ranges (rdfs:range)</span>
          <span className="inspector-count-pill">{prop.ranges.length}</span>
        </div>
        <div className="inspector-chip-list">
          {prop.ranges.length === 0 ? (
            <span className="inspector-muted">No range declared (any owl:Thing)</span>
          ) : (
            prop.ranges.map((rng) => (
              <span key={rng} className="inspector-axiom-chip">
                <button
                  type="button"
                  className="inspector-chip-link"
                  title={`Inspect ${rng}`}
                  onClick={() => requestFocusIri(rng)}
                >
                  {compactIri(rng, prefixes)}
                </button>
                {!readOnly && (
                  <button
                    type="button"
                    className="inspector-chip-remove"
                    aria-label={`Remove range ${compactIri(rng, prefixes)}`}
                    onClick={() => handleRemoveRange(rng)}
                  >
                    <Icon name={declineIcon} />
                  </button>
                )}
              </span>
            ))
          )}
        </div>
        {!readOnly && (
          <div className="inspector-picker-row">
            <Select
              aria-label="Add range class"
              className="inspector-picker-select"
              onChange={(e) => setRangeToAdd(e.detail.selectedOption?.dataset.iri || '')}
            >
              {availableRangeClasses.map((c) => (
                <Option
                  key={c.iri}
                  data-iri={c.iri}
                  selected={rangeToAdd ? c.iri === rangeToAdd : c.iri === availableRangeClasses[0]?.iri}
                >
                  {c.curie} — {c.label}
                </Option>
              ))}
              <Option data-iri="__custom__" selected={rangeToAdd === '__custom__'}>
                Custom IRI / CURIE…
              </Option>
            </Select>
            <Button
              design="Default"
              icon={addIcon}
              aria-label="Add range"
              data-testid="add-range-btn"
              onClick={handleAddRange}
            >
              Add
            </Button>
          </div>
        )}
        {!readOnly && rangeToAdd === '__custom__' && (
          <Input
            value={customRange}
            placeholder="kg:CustomClass or https://…"
            aria-label="Custom range IRI"
            onInput={(e) => setCustomRange(e.target.value)}
          />
        )}
      </section>

      {/* Hierarchy & Inverse */}
      <section className="inspector-section" aria-label="Property Hierarchy and Inverse">
        <div className="inspector-section-header">
          <span>Hierarchy &amp; Inverse</span>
        </div>
        <div className="inspector-field">
          <Label>rdfs:subPropertyOf</Label>
          <Select
            aria-label="Super-property (rdfs:subPropertyOf)"
            disabled={readOnly}
            onChange={(e) =>
              handleSuperPropertyChange(e.detail.selectedOption?.dataset.iri || '')
            }
          >
            <Option data-iri="" selected={!currentSuperProp}>
              (None)
            </Option>
            {otherObjectProperties.map((p) => (
              <Option key={p.iri} data-iri={p.iri} selected={p.iri === currentSuperProp}>
                {p.curie} — {p.label}
              </Option>
            ))}
          </Select>
        </div>

        <div className="inspector-field">
          <Label>owl:inverseOf</Label>
          <div className="inspector-picker-row">
            <Select
              aria-label="Inverse property (owl:inverseOf)"
              className="inspector-picker-select"
              disabled={readOnly}
              onChange={(e) =>
                handleInverseOfChange(e.detail.selectedOption?.dataset.iri || '')
              }
            >
              <Option data-iri="" selected={!prop.inverseOf}>
                (None)
              </Option>
              {otherObjectProperties.map((p) => (
                <Option key={p.iri} data-iri={p.iri} selected={p.iri === prop.inverseOf}>
                  {p.curie} — {p.label}
                </Option>
              ))}
            </Select>
            {prop.inverseOf && (
              <Button
                design="Transparent"
                tooltip={`Inspect ${compactIri(prop.inverseOf, prefixes)}`}
                onClick={() => setSelectedIri(prop.inverseOf)}
              >
                Inspect
              </Button>
            )}
          </div>
        </div>
      </section>

      {/* Diagnostics */}
      {propDiagnostics.length > 0 && (
        <section className="inspector-section" aria-label="Property Diagnostics">
          <div className="inspector-section-header">
            <span>Diagnostics</span>
            <span className="inspector-count-pill">{propDiagnostics.length}</span>
          </div>
          <div className="inspector-diag-list">
            {propDiagnostics.map((d, idx) => (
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
