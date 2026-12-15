import { useMemo, useState } from 'react';
import { Button } from '@ui5/webcomponents-react/Button';
import { Input } from '@ui5/webcomponents-react/Input';
import { Label } from '@ui5/webcomponents-react/Label';
import { MessageStrip } from '@ui5/webcomponents-react/MessageStrip';
import { Option } from '@ui5/webcomponents-react/Option';
import { Select } from '@ui5/webcomponents-react/Select';
import { TextArea } from '@ui5/webcomponents-react/TextArea';
import acceptIcon from '@ui5/webcomponents-icons/dist/accept.js';
import declineIcon from '@ui5/webcomponents-icons/dist/decline.js';
import deleteIcon from '@ui5/webcomponents-icons/dist/delete.js';
import {
  IRI_RE,
  KNOWN_DATATYPES,
  compactIri,
  expandIri,
} from '@tutorials/ontology/constants.js';
import type {
  ClassPropertyInfo,
  DatatypePropertyInfo,
} from '@tutorials/ontology/rdf-model.js';
import { useOntologyStore } from '../../store/useOntologyStore';

export interface PropertyShaclEditorProps {
  classIri: string;
  mode: 'create' | 'edit';
  property?: ClassPropertyInfo;
  datatypeDef?: DatatypePropertyInfo;
  readOnly: boolean;
  onDone: () => void;
}

export function validateRegexPattern(pattern: string): string | null {
  if (!pattern) return null;
  try {
    // eslint-disable-next-line no-new
    new RegExp(pattern);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : 'Invalid regular expression';
  }
}

export function parseOptionalInt(raw: string): { value: number | null; error: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) return { value: null, error: null };
  if (!/^-?\d+$/.test(trimmed)) {
    return { value: null, error: `"${trimmed}" must be an integer` };
  }
  const num = Number.parseInt(trimmed, 10);
  return { value: num, error: null };
}

export default function PropertyShaclEditor({
  classIri,
  mode,
  property,
  datatypeDef,
  readOnly,
  onDone,
}: PropertyShaclEditorProps) {
  const prefixes = useOntologyStore((s) => s.prefixes);
  const workspace = useOntologyStore((s) => s.workspace);
  const classes = useOntologyStore((s) => s.classes);
  const datatypeProperties = useOntologyStore((s) => s.datatypeProperties);
  const applyCommand = useOntologyStore((s) => s.applyCommand);

  const defaultPrefix = workspace?.defaultPrefix || 'kg';

  const datatypeOptions = useMemo(() => {
    const list = [...KNOWN_DATATYPES].map((iri) => ({
      iri,
      curie: compactIri(iri, prefixes),
    }));
    if (property?.datatype && !KNOWN_DATATYPES.has(property.datatype)) {
      list.unshift({
        iri: property.datatype,
        curie: compactIri(property.datatype, prefixes),
      });
    }
    return list;
  }, [prefixes, property?.datatype]);

  const [propNameInput, setPropNameInput] = useState(property?.pathCurie || '');
  const [label, setLabel] = useState(property?.name || property?.label || datatypeDef?.label || '');
  const [description, setDescription] = useState(
    property?.description || property?.comment || datatypeDef?.comment || ''
  );
  // Edit mode preserves unconstrained shapes as '' (never silently defaults to xsd:string!)
  const [datatypeIri, setDatatypeIri] = useState(
    mode === 'edit'
      ? property?.datatype || ''
      : 'http://www.w3.org/2001/XMLSchema#string'
  );
  const [minCountStr, setMinCountStr] = useState(
    property?.minCount !== null && property?.minCount !== undefined ? String(property.minCount) : ''
  );
  const [maxCountStr, setMaxCountStr] = useState(
    property?.maxCount !== null && property?.maxCount !== undefined ? String(property.maxCount) : ''
  );
  const [pattern, setPattern] = useState(property?.pattern || '');
  // Newline-separated sh:in values preserve values containing commas; track dirty flag
  // so untouched sh:in lists (including typed RDF literals) are never rewritten.
  const [inValuesStr, setInValuesStr] = useState(
    property?.inValues?.length ? property.inValues.join('\n') : ''
  );
  const [inValuesDirty, setInValuesDirty] = useState(false);
  const [orderStr, setOrderStr] = useState(
    property?.order !== null && property?.order !== undefined ? String(property.order) : ''
  );
  const [confirmDeleteProp, setConfirmDeleteProp] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const patternError = useMemo(() => validateRegexPattern(pattern.trim()), [pattern]);
  const minParsed = useMemo(() => parseOptionalInt(minCountStr), [minCountStr]);
  const maxParsed = useMemo(() => parseOptionalInt(maxCountStr), [maxCountStr]);
  const orderParsed = useMemo(() => parseOptionalInt(orderStr), [orderStr]);

  const cardinalityError = useMemo(() => {
    if (minParsed.error) return `sh:minCount — ${minParsed.error}`;
    if (maxParsed.error) return `sh:maxCount — ${maxParsed.error}`;
    if (orderParsed.error) return `sh:order — ${orderParsed.error}`;
    if (minParsed.value !== null && minParsed.value < 0) {
      return 'sh:minCount cannot be negative.';
    }
    if (maxParsed.value !== null && maxParsed.value < 0) {
      return 'sh:maxCount cannot be negative.';
    }
    if (
      minParsed.value !== null &&
      maxParsed.value !== null &&
      maxParsed.value < minParsed.value
    ) {
      return `sh:maxCount (${maxParsed.value}) cannot be less than sh:minCount (${minParsed.value}).`;
    }
    return null;
  }, [minParsed, maxParsed, orderParsed]);

  const validationError = submitError || patternError || cardinalityError;

  // Count how many classes reference this property (via SHACL shapes or rdfs:domain)
  const globalUsageCount = useMemo(() => {
    if (!property) return 0;
    const clsIris = new Set<string>();
    for (const c of classes) {
      if (c.shaclProperties.some((p) => p.path === property.path)) {
        clsIris.add(c.iri);
      }
    }
    const existing = datatypeDef || datatypeProperties.find((d) => d.iri === property.path);
    for (const d of existing?.domains || []) {
      clsIris.add(d);
    }
    return clsIris.size;
  }, [classes, datatypeDef, datatypeProperties, property]);

  const resolvePathIri = (): string | null => {
    if (mode === 'edit' && property) return property.path;
    const raw = propNameInput.trim();
    if (!raw) {
      setSubmitError(`Enter a property CURIE or local name (e.g. ${defaultPrefix}:difficulty).`);
      return null;
    }
    const candidate =
      raw.includes(':') || raw.startsWith('http://') || raw.startsWith('https://') || raw.startsWith('urn:')
        ? raw
        : `${defaultPrefix}:${raw.replace(/\s+/g, '')}`;
    const expanded = expandIri(candidate, prefixes);
    if (!expanded || !IRI_RE.test(expanded)) {
      setSubmitError(`Could not expand "${candidate}" to a valid IRI. Use a declared prefix or full http(s):// IRI.`);
      return null;
    }
    return expanded;
  };

  const handleSave = () => {
    if (readOnly) return;
    setSubmitError(null);
    if (patternError || cardinalityError) return;

    const pathIri = resolvePathIri();
    if (!pathIri) return;

    const cleanLabel = label.trim();
    const cleanDesc = description.trim();
    const cleanPattern = pattern.trim();

    // Look up any existing owl:DatatypeProperty by expanded IRI in BOTH create and edit modes
    // so attaching an existing property to another class never drops its other domains or
    // overwrites its global rdfs:label, rdfs:comment, or rdfs:range.
    const existingDef =
      datatypeProperties.find((dp) => dp.iri === pathIri) ||
      (mode === 'edit' && datatypeDef?.iri === pathIri ? datatypeDef : undefined);

    if (!existingDef && mode === 'create') {
      // Brand-new owl:DatatypeProperty: declare it globally with initial metadata
      const ok = applyCommand({
        type: 'UPSERT_DATATYPE_PROPERTY',
        iri: pathIri,
        label: cleanLabel || compactIri(pathIri, prefixes).split(':').pop() || pathIri,
        comment: cleanDesc,
        domainIris: [classIri],
        rangeIri: datatypeIri || null,
        isFunctional: maxParsed.value === 1,
      });
      if (!ok) {
        setSubmitError(
          useOntologyStore.getState().notice?.text || 'Could not declare datatype property.'
        );
        return;
      }
    } else if (existingDef) {
      // Existing global owl:DatatypeProperty: NEVER overwrite global label/comment/range!
      // Only merge this class into domainIris if missing, and only toggle isFunctional when
      // the property is exclusively owned by this single class.
      const needsDomainMerge = !existingDef.domains.includes(classIri);
      const isSingleClassOwned =
        existingDef.domains.length === 0 ||
        (existingDef.domains.length === 1 && existingDef.domains[0] === classIri);

      let nextFunctional: boolean | undefined;
      if (isSingleClassOwned) {
        if (maxParsed.value === 1 && !existingDef.isFunctional) {
          nextFunctional = true;
        } else if (maxParsed.value !== 1 && existingDef.isFunctional) {
          nextFunctional = false;
        }
      }

      if (needsDomainMerge || nextFunctional !== undefined) {
        const patch: Record<string, unknown> = {
          type: 'UPSERT_DATATYPE_PROPERTY',
          iri: pathIri,
        };
        if (needsDomainMerge) {
          patch.domainIris = [...new Set([...existingDef.domains, classIri])];
        }
        if (nextFunctional !== undefined) {
          patch.isFunctional = nextFunctional;
        }
        const ok = applyCommand(patch);
        if (!ok) {
          setSubmitError(
            useOntologyStore.getState().notice?.text || 'Could not update datatype property.'
          );
          return;
        }
      }
    }

    // Update attached SHACL sh:PropertyShape on THIS class only.
    // Omit `inValues` when untouched so existing typed RDF lists are preserved verbatim.
    const shaclCmd: Record<string, unknown> = {
      type: 'UPDATE_SHACL_CONSTRAINT',
      classIri,
      pathIri,
      name: cleanLabel || null,
      description: cleanDesc || null,
      datatypeIri: datatypeIri || null,
      minCount: minParsed.value,
      maxCount: maxParsed.value,
      pattern: cleanPattern || null,
      order: orderParsed.value,
    };
    if (inValuesDirty) {
      shaclCmd.inValues = inValuesStr
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
    }

    const shaclOk = applyCommand(shaclCmd);
    if (!shaclOk) {
      setSubmitError(
        useOntologyStore.getState().notice?.text || 'Could not save SHACL property shape.'
      );
      return;
    }

    onDone();
  };

  const handleRemoveConstraint = () => {
    if (readOnly || !property) return;
    const ok = applyCommand({
      type: 'UPDATE_SHACL_CONSTRAINT',
      classIri,
      pathIri: property.path,
      remove: true,
    });
    if (ok) onDone();
  };

  const handleDeleteDatatypeProperty = () => {
    if (readOnly || !property) return;
    const ok = applyCommand({
      type: 'DELETE_DATATYPE_PROPERTY',
      iri: property.path,
      removeShapes: true,
    });
    if (ok) onDone();
  };

  const resolvedDatatypeDef =
    datatypeDef || (property ? datatypeProperties.find((d) => d.iri === property.path) : undefined);

  return (
    <div
      className="inspector-prop-editor"
      data-testid={mode === 'create' ? 'add-property-form' : `edit-property-form-${property?.pathCurie}`}
    >
      <div className="inspector-prop-editor-title">
        {mode === 'create' ? 'Add Datatype Property & SHACL Shape' : `Edit ${property?.pathCurie} (SHACL Shape)`}
      </div>

      {validationError && (
        <MessageStrip design="Negative" hideCloseButton>
          {validationError}
        </MessageStrip>
      )}

      {mode === 'create' && (
        <div className="inspector-field">
          <Label for="prop-curie-input" required>
            Property CURIE / Local Name
          </Label>
          <Input
            id="prop-curie-input"
            value={propNameInput}
            placeholder={`${defaultPrefix}:difficulty`}
            disabled={readOnly}
            aria-label="Property CURIE or local name"
            onInput={(e) => {
              setSubmitError(null);
              setPropNameInput(e.target.value);
            }}
          />
        </div>
      )}

      <div className="inspector-field-grid">
        <div className="inspector-field">
          <Label>Shape Name (sh:name)</Label>
          <Input
            value={label}
            placeholder="Human-readable name"
            disabled={readOnly}
            aria-label="Property label"
            onInput={(e) => setLabel(e.target.value)}
          />
        </div>

        <div className="inspector-field">
          <Label>Datatype (sh:datatype)</Label>
          <Select
            aria-label="SHACL Datatype"
            disabled={readOnly}
            onChange={(e) => {
              const iri = e.detail.selectedOption?.dataset.iri || '';
              setDatatypeIri(iri);
            }}
          >
            <Option data-iri="" selected={!datatypeIri}>
              (None / Unconstrained)
            </Option>
            {datatypeOptions.map((dt) => (
              <Option key={dt.iri} data-iri={dt.iri} selected={dt.iri === datatypeIri}>
                {dt.curie}
              </Option>
            ))}
          </Select>
        </div>
      </div>

      <div className="inspector-field">
        <Label>Shape Description (sh:description)</Label>
        <TextArea
          rows={2}
          value={description}
          placeholder="Explain semantics, allowed values, or projection source…"
          disabled={readOnly}
          aria-label="Property description"
          onInput={(e) => setDescription(e.target.value)}
        />
      </div>

      <div className="inspector-field-grid-3">
        <div className="inspector-field">
          <Label>minCount</Label>
          <Input
            value={minCountStr}
            placeholder="0"
            disabled={readOnly}
            aria-label="SHACL minCount"
            onInput={(e) => setMinCountStr(e.target.value)}
          />
        </div>
        <div className="inspector-field">
          <Label>maxCount</Label>
          <Input
            value={maxCountStr}
            placeholder="*"
            disabled={readOnly}
            aria-label="SHACL maxCount"
            onInput={(e) => setMaxCountStr(e.target.value)}
          />
        </div>
        <div className="inspector-field">
          <Label>sh:order</Label>
          <Input
            value={orderStr}
            placeholder="10"
            disabled={readOnly}
            aria-label="SHACL order"
            onInput={(e) => setOrderStr(e.target.value)}
          />
        </div>
      </div>

      <div className="inspector-field">
        <Label>Regex Pattern (sh:pattern)</Label>
        <Input
          value={pattern}
          placeholder="^[0-9]+(#[0-9]+)?$"
          disabled={readOnly}
          valueState={patternError ? 'Negative' : 'None'}
          aria-label="SHACL pattern regex"
          onInput={(e) => setPattern(e.target.value)}
        />
      </div>

      <div className="inspector-field">
        <Label>Allowed Enum Values (sh:in, one per line)</Label>
        <TextArea
          rows={3}
          value={inValuesStr}
          placeholder={'beginner\nintermediate\nadvanced'}
          disabled={readOnly}
          aria-label="SHACL allowed values"
          onInput={(e) => {
            setInValuesStr(e.target.value);
            setInValuesDirty(true);
          }}
        />
      </div>

      <div className="inspector-prop-editor-actions">
        <Button
          design="Emphasized"
          icon={acceptIcon}
          disabled={readOnly || Boolean(patternError || cardinalityError)}
          onClick={handleSave}
          data-testid="save-property-shacl-btn"
        >
          {mode === 'create' ? 'Add Property' : 'Save Constraint'}
        </Button>
        <Button design="Transparent" icon={declineIcon} onClick={onDone}>
          Cancel
        </Button>
        {mode === 'edit' && property && !readOnly && (
          <Button
            design="Transparent"
            tooltip="Remove SHACL PropertyShape from this class only (keeps global owl:DatatypeProperty)"
            onClick={handleRemoveConstraint}
            data-testid="remove-shacl-constraint-btn"
          >
            Remove Shape
          </Button>
        )}
      </div>

      {mode === 'edit' && resolvedDatatypeDef && !readOnly && (
        <div className="inspector-danger-inline">
          {!confirmDeleteProp ? (
            <Button
              design="Negative"
              icon={deleteIcon}
              onClick={() => setConfirmDeleteProp(true)}
              data-testid="delete-datatype-prop-btn"
            >
              Delete Property Globally
            </Button>
          ) : (
            <div className="inspector-confirm-row">
              <span className="inspector-confirm-text">
                Delete <code>{property?.pathCurie}</code> globally from ontology
                {globalUsageCount > 1
                  ? ` (removes SHACL shapes across ${globalUsageCount} classes)`
                  : ''}
                ?
              </span>
              <Button
                design="Negative"
                onClick={handleDeleteDatatypeProperty}
                data-testid="confirm-delete-datatype-prop-btn"
              >
                Confirm Global Delete
              </Button>
              <Button design="Transparent" onClick={() => setConfirmDeleteProp(false)}>
                Keep
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
