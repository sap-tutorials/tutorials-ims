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
import commandLineIcon from '@ui5/webcomponents-icons/dist/command-line-interfaces.js';
import deleteIcon from '@ui5/webcomponents-icons/dist/delete.js';
import addIcon from '@ui5/webcomponents-icons/dist/add.js';
import declineIcon from '@ui5/webcomponents-icons/dist/decline.js';
import errorIcon from '@ui5/webcomponents-icons/dist/error.js';
import alertIcon from '@ui5/webcomponents-icons/dist/alert.js';
import infoIcon from '@ui5/webcomponents-icons/dist/message-information.js';
import { IRI_RE, compactIri, expandIri } from '@tutorials/ontology/constants.js';
import type { ObjectPropertyInfo } from '@tutorials/ontology/rdf-model.js';
import { useOntologyStore } from '../../store/useOntologyStore';
import { findSubjectLine } from '../../editor/turtle-language';
import { generateEdgeSparqlQuery } from '../../lib/sparql-presets';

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
  const requestSparqlQuery = useOntologyStore((s) => s.requestSparqlQuery);

  const [label, setLabel] = useState(prop.label);
  const [comment, setComment] = useState(prop.comment);
  const [domainToAdd, setDomainToAdd] = useState('');
  const [rangeToAdd, setRangeToAdd] = useState('');
  const [superPropToAdd, setSuperPropToAdd] = useState('');
  const [customDomain, setCustomDomain] = useState('');
  const [customRange, setCustomRange] = useState('');
  const [customSuperProp, setCustomSuperProp] = useState('');
  const [domainError, setDomainError] = useState<string | null>(null);
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [superPropError, setSuperPropError] = useState<string | null>(null);
  const [copiedIri, setCopiedIri] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Only reset draft inputs when switching to a different ObjectProperty IRI
  // (never wipe user drafts on unrelated trait toggle re-renders!)
  useEffect(() => {
    setLabel(prop.label);
    setComment(prop.comment);
    setDomainToAdd('');
    setRangeToAdd('');
    setSuperPropToAdd('');
    setCustomDomain('');
    setCustomRange('');
    setCustomSuperProp('');
    setDomainError(null);
    setRangeError(null);
    setSuperPropError(null);
    setConfirmDelete(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prop.iri]);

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

  const availableSuperProperties = useMemo(
    () => otherObjectProperties.filter((p) => !prop.superProperties.includes(p.iri)),
    [otherObjectProperties, prop.superProperties]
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
    setDomainError(null);
    const raw =
      domainToAdd === '__custom__'
        ? customDomain.trim()
        : domainToAdd || availableDomainClasses[0]?.iri || '';
    if (!raw) {
      setDomainError('Select a class or enter a valid CURIE / http(s):// IRI.');
      return;
    }
    const expanded = expandIri(raw, prefixes);
    if (!expanded || !IRI_RE.test(expanded)) {
      setDomainError(`Invalid domain IRI or undeclared prefix: "${raw}".`);
      return;
    }
    if (prop.domains.includes(expanded)) {
      setDomainError(`${compactIri(expanded, prefixes)} is already in rdfs:domain.`);
      return;
    }
    const ok = applyCommand({
      type: 'UPSERT_OBJECT_PROPERTY',
      iri: prop.iri,
      domainIris: [...prop.domains, expanded],
    });
    if (ok) {
      setDomainToAdd('');
      setCustomDomain('');
    }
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
    setRangeError(null);
    const raw =
      rangeToAdd === '__custom__'
        ? customRange.trim()
        : rangeToAdd || availableRangeClasses[0]?.iri || '';
    if (!raw) {
      setRangeError('Select a class or enter a valid CURIE / http(s):// IRI.');
      return;
    }
    const expanded = expandIri(raw, prefixes);
    if (!expanded || !IRI_RE.test(expanded)) {
      setRangeError(`Invalid range IRI or undeclared prefix: "${raw}".`);
      return;
    }
    if (prop.ranges.includes(expanded)) {
      setRangeError(`${compactIri(expanded, prefixes)} is already in rdfs:range.`);
      return;
    }
    const ok = applyCommand({
      type: 'UPSERT_OBJECT_PROPERTY',
      iri: prop.iri,
      rangeIris: [...prop.ranges, expanded],
    });
    if (ok) {
      setRangeToAdd('');
      setCustomRange('');
    }
  };

  const handleRemoveRange = (rangeIri: string) => {
    if (readOnly) return;
    applyCommand({
      type: 'UPSERT_OBJECT_PROPERTY',
      iri: prop.iri,
      rangeIris: prop.ranges.filter((r) => r !== rangeIri),
    });
  };

  const handleAddSuperProperty = () => {
    if (readOnly) return;
    setSuperPropError(null);
    const raw =
      superPropToAdd === '__custom__'
        ? customSuperProp.trim()
        : superPropToAdd || availableSuperProperties[0]?.iri || '';
    if (!raw) {
      setSuperPropError('Select a super-property or enter a valid CURIE / http(s):// IRI.');
      return;
    }
    const expanded = expandIri(raw, prefixes);
    if (!expanded || !IRI_RE.test(expanded)) {
      setSuperPropError(`Invalid super-property IRI or undeclared prefix: "${raw}".`);
      return;
    }
    if (expanded === prop.iri) {
      setSuperPropError('A property cannot be rdfs:subPropertyOf itself.');
      return;
    }
    if (prop.superProperties.includes(expanded)) {
      setSuperPropError(`${compactIri(expanded, prefixes)} is already a super-property.`);
      return;
    }
    const ok = applyCommand({
      type: 'UPSERT_OBJECT_PROPERTY',
      iri: prop.iri,
      superPropertyIris: [...prop.superProperties, expanded],
    });
    if (ok) {
      setSuperPropToAdd('');
      setCustomSuperProp('');
    }
  };

  const handleRemoveSuperProperty = (supIri: string) => {
    if (readOnly) return;
    applyCommand({
      type: 'UPSERT_OBJECT_PROPERTY',
      iri: prop.iri,
      superPropertyIris: prop.superProperties.filter((s) => s !== supIri),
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
    const ok = applyCommand({
      type: 'DELETE_OBJECT_PROPERTY',
      iri: prop.iri,
    });
    if (ok) setConfirmDelete(false);
  };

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
          <Button
            design="Default"
            icon={commandLineIcon}
            onClick={() =>
              requestSparqlQuery(
                generateEdgeSparqlQuery(prop.iri, prop.domains, prop.ranges, prefixes),
                prop.curie
              )
            }
            data-testid="inspector-objprop-sparql-btn"
          >
            Query in SPARQL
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
              onChange={(e) => {
                setDomainError(null);
                setDomainToAdd(e.detail.selectedOption?.dataset.iri || '');
              }}
            >
              {availableDomainClasses.map((c) => (
                <Option
                  key={c.iri}
                  data-iri={c.iri}
                  selected={
                    domainToAdd ? c.iri === domainToAdd : c.iri === availableDomainClasses[0]?.iri
                  }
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
            onInput={(e) => {
              setDomainError(null);
              setCustomDomain(e.target.value);
            }}
          />
        )}
        {domainError && (
          <MessageStrip design="Negative" hideCloseButton>
            {domainError}
          </MessageStrip>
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
              onChange={(e) => {
                setRangeError(null);
                setRangeToAdd(e.detail.selectedOption?.dataset.iri || '');
              }}
            >
              {availableRangeClasses.map((c) => (
                <Option
                  key={c.iri}
                  data-iri={c.iri}
                  selected={
                    rangeToAdd ? c.iri === rangeToAdd : c.iri === availableRangeClasses[0]?.iri
                  }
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
            onInput={(e) => {
              setRangeError(null);
              setCustomRange(e.target.value);
            }}
          />
        )}
        {rangeError && (
          <MessageStrip design="Negative" hideCloseButton>
            {rangeError}
          </MessageStrip>
        )}
      </section>

      {/* Hierarchy & Inverse (multi-parent rdfs:subPropertyOf preserved!) */}
      <section className="inspector-section" aria-label="Property Hierarchy and Inverse">
        <div className="inspector-section-header">
          <span>Hierarchy &amp; Inverse</span>
        </div>

        <div className="inspector-axiom-group" data-testid="subproperty-group">
          <div className="inspector-axiom-header">
            <span className="inspector-axiom-title">Super-properties</span>
            <code className="inspector-axiom-pred">rdfs:subPropertyOf</code>
          </div>
          <div className="inspector-chip-list">
            {prop.superProperties.length === 0 ? (
              <span className="inspector-muted">None</span>
            ) : (
              prop.superProperties.map((sup) => {
                const supCurie = compactIri(sup, prefixes);
                return (
                  <span key={sup} className="inspector-axiom-chip">
                    <button
                      type="button"
                      className="inspector-chip-link"
                      title={`Inspect ${sup}`}
                      onClick={() => setSelectedIri(sup)}
                    >
                      {supCurie}
                    </button>
                    {!readOnly && (
                      <button
                        type="button"
                        className="inspector-chip-remove"
                        aria-label={`Remove rdfs:subPropertyOf ${supCurie}`}
                        data-testid={`remove-subproperty-${supCurie}`}
                        onClick={() => handleRemoveSuperProperty(sup)}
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
                aria-label="Add super-property (rdfs:subPropertyOf)"
                className="inspector-picker-select"
                data-testid="select-subproperty"
                onChange={(e) => {
                  setSuperPropError(null);
                  setSuperPropToAdd(e.detail.selectedOption?.dataset.iri || '');
                }}
              >
                {availableSuperProperties.map((p) => (
                  <Option
                    key={p.iri}
                    data-iri={p.iri}
                    selected={
                      superPropToAdd
                        ? p.iri === superPropToAdd
                        : p.iri === availableSuperProperties[0]?.iri
                    }
                  >
                    {p.curie} — {p.label}
                  </Option>
                ))}
                <Option data-iri="__custom__" selected={superPropToAdd === '__custom__'}>
                  Custom IRI / CURIE…
                </Option>
              </Select>
              <Button
                design="Default"
                icon={addIcon}
                aria-label="Add super-property"
                data-testid="add-subproperty-btn"
                onClick={handleAddSuperProperty}
              >
                Add
              </Button>
            </div>
          )}
          {!readOnly && superPropToAdd === '__custom__' && (
            <Input
              value={customSuperProp}
              placeholder="skos:broader or https://…"
              aria-label="Custom super-property IRI"
              onInput={(e) => {
                setSuperPropError(null);
                setCustomSuperProp(e.target.value);
              }}
            />
          )}
          {superPropError && (
            <MessageStrip design="Negative" hideCloseButton>
              {superPropError}
            </MessageStrip>
          )}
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
