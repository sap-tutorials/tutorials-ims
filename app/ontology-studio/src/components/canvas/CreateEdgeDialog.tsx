import { useEffect, useState } from 'react';
import { Bar } from '@ui5/webcomponents-react/Bar';
import { Button } from '@ui5/webcomponents-react/Button';
import { CheckBox } from '@ui5/webcomponents-react/CheckBox';
import { Dialog } from '@ui5/webcomponents-react/Dialog';
import { Input } from '@ui5/webcomponents-react/Input';
import { Label } from '@ui5/webcomponents-react/Label';
import { MessageStrip } from '@ui5/webcomponents-react/MessageStrip';
import { Option } from '@ui5/webcomponents-react/Option';
import { Select } from '@ui5/webcomponents-react/Select';
import { compactIri, expandIri } from '@tutorials/ontology/constants.js';
import { useOntologyStore } from '../../store/useOntologyStore';
import { findSubjectLine } from '../../editor/turtle-language';

export type PendingEdgeRelation =
  | 'subClassOf'
  | 'newObjectProperty'
  | 'existingObjectProperty'
  | 'equivalentClass'
  | 'disjointWith';

export interface CreateEdgeDialogProps {
  open: boolean;
  sourceIri: string | null;
  targetIri: string | null;
  onClose: () => void;
}

export default function CreateEdgeDialog({
  open,
  sourceIri,
  targetIri,
  onClose,
}: CreateEdgeDialogProps) {
  const prefixes = useOntologyStore((s) => s.prefixes);
  const workspace = useOntologyStore((s) => s.workspace);
  const objectProperties = useOntologyStore((s) => s.objectProperties);
  const applyCommand = useOntologyStore((s) => s.applyCommand);
  const setSelectedIri = useOntologyStore((s) => s.setSelectedIri);
  const requestRevealLine = useOntologyStore((s) => s.requestRevealLine);

  const defaultPrefix = workspace?.defaultPrefix || 'kg';
  const isSelfLoop = Boolean(sourceIri && targetIri && sourceIri === targetIri);

  const [relation, setRelation] = useState<PendingEdgeRelation>('newObjectProperty');
  const [propName, setPropName] = useState('');
  const [propLabel, setPropLabel] = useState('');
  const [existingPropIri, setExistingPropIri] = useState('');
  const [isSymmetric, setIsSymmetric] = useState(false);
  const [isFunctional, setIsFunctional] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setRelation(isSelfLoop ? 'newObjectProperty' : 'subClassOf');
      setPropName('');
      setPropLabel('');
      setExistingPropIri(objectProperties[0]?.iri || '');
      setIsSymmetric(false);
      setIsFunctional(false);
      setErrorMsg(null);
    }
  }, [open, isSelfLoop, objectProperties]);

  if (!sourceIri || !targetIri) return null;

  const sourceCurie = compactIri(sourceIri, prefixes);
  const targetCurie = compactIri(targetIri, prefixes);

  const handleSubmit = () => {
    setErrorMsg(null);

    if (relation === 'subClassOf') {
      if (isSelfLoop) {
        setErrorMsg('A class cannot be rdfs:subClassOf itself.');
        return;
      }
      applyCommand({
        type: 'ADD_SUBCLASS',
        classIri: sourceIri,
        superClassIri: targetIri,
      });
      const line = findSubjectLine(useOntologyStore.getState().turtleSource, sourceCurie, sourceIri);
      requestRevealLine(line, 1);
      onClose();
      return;
    }

    if (relation === 'equivalentClass') {
      if (isSelfLoop) {
        setErrorMsg('Select two distinct classes for owl:equivalentClass.');
        return;
      }
      applyCommand({
        type: 'ADD_EQUIVALENT_CLASS',
        classIri: sourceIri,
        equivalentClassIri: targetIri,
      });
      const line = findSubjectLine(useOntologyStore.getState().turtleSource, sourceCurie, sourceIri);
      requestRevealLine(line, 1);
      onClose();
      return;
    }

    if (relation === 'disjointWith') {
      if (isSelfLoop) {
        setErrorMsg('A class cannot be owl:disjointWith itself.');
        return;
      }
      applyCommand({
        type: 'ADD_DISJOINT_CLASS',
        classIri: sourceIri,
        disjointClassIri: targetIri,
      });
      const line = findSubjectLine(useOntologyStore.getState().turtleSource, sourceCurie, sourceIri);
      requestRevealLine(line, 1);
      onClose();
      return;
    }

    if (relation === 'existingObjectProperty') {
      const existing = objectProperties.find((p) => p.iri === existingPropIri);
      if (!existing) {
        setErrorMsg('Select an existing owl:ObjectProperty.');
        return;
      }
      const mergedDomains = [...new Set([...existing.domains, sourceIri])];
      const mergedRanges = [...new Set([...existing.ranges, targetIri])];
      applyCommand({
        type: 'CREATE_OBJECT_PROPERTY',
        iri: existing.iri,
        domainIris: mergedDomains,
        rangeIris: mergedRanges,
      });
      setSelectedIri(existing.iri);
      const line = findSubjectLine(
        useOntologyStore.getState().turtleSource,
        existing.curie,
        existing.iri
      );
      requestRevealLine(line, 1);
      onClose();
      return;
    }

    // New owl:ObjectProperty
    const raw = propName.trim();
    if (!raw) {
      setErrorMsg(`Enter a property CURIE or local name (e.g. ${defaultPrefix}:dependsOn).`);
      return;
    }
    const curieOrIri =
      raw.includes(':') || raw.startsWith('http://') || raw.startsWith('https://')
        ? raw
        : `${defaultPrefix}:${raw.replace(/\s+/g, '')}`;
    const expanded = expandIri(curieOrIri, prefixes);
    if (!expanded || (!expanded.startsWith('http://') && !expanded.startsWith('https://'))) {
      setErrorMsg(`Could not expand "${curieOrIri}". Use a declared prefix or full IRI.`);
      return;
    }

    applyCommand({
      type: 'CREATE_OBJECT_PROPERTY',
      iri: expanded,
      label: propLabel.trim() || (curieOrIri.split(':').pop() || curieOrIri),
      domainIris: [sourceIri],
      rangeIris: [targetIri],
      isSymmetric,
      isFunctional,
    });
    setSelectedIri(expanded);
    const line = findSubjectLine(useOntologyStore.getState().turtleSource, curieOrIri, expanded);
    requestRevealLine(line, 1);
    onClose();
  };

  return (
    <Dialog
      open={open}
      headerText="Create Semantic Relation"
      className="canvas-action-dialog"
      onClose={onClose}
      footer={
        <Bar
          design="Footer"
          endContent={
            <div className="dialog-footer-actions">
              <Button design="Transparent" onClick={onClose}>
                Cancel
              </Button>
              <Button design="Emphasized" onClick={handleSubmit}>
                Add Relation
              </Button>
            </div>
          }
        />
      }
    >
      <div className="canvas-dialog-body">
        <div className="edge-dialog-endpoints">
          <span className="edge-dialog-node">{sourceCurie}</span>
          <span className="edge-dialog-arrow">{isSelfLoop ? '↻' : '→'}</span>
          <span className="edge-dialog-node">{targetCurie}</span>
        </div>

        {errorMsg && (
          <MessageStrip design="Negative" hideCloseButton>
            {errorMsg}
          </MessageStrip>
        )}

        <div className="canvas-dialog-field">
          <Label required for="edge-relation-kind">
            Relation Type
          </Label>
          <Select
            id="edge-relation-kind"
            onChange={(e) => {
              const val = e.detail.selectedOption?.dataset.rel as PendingEdgeRelation | undefined;
              if (val) {
                setRelation(val);
                setErrorMsg(null);
              }
            }}
          >
            {!isSelfLoop && (
              <Option data-rel="subClassOf" selected={relation === 'subClassOf'}>
                rdfs:subClassOf (▷ Subclass Inheritance)
              </Option>
            )}
            <Option data-rel="newObjectProperty" selected={relation === 'newObjectProperty'}>
              owl:ObjectProperty (New Named Edge)
            </Option>
            {objectProperties.length > 0 && (
              <Option
                data-rel="existingObjectProperty"
                selected={relation === 'existingObjectProperty'}
              >
                owl:ObjectProperty (Extend Existing Property)
              </Option>
            )}
            {!isSelfLoop && (
              <Option data-rel="equivalentClass" selected={relation === 'equivalentClass'}>
                owl:equivalentClass (≡ Double-Line Equivalence)
              </Option>
            )}
            {!isSelfLoop && (
              <Option data-rel="disjointWith" selected={relation === 'disjointWith'}>
                owl:disjointWith (⊥ Disjoint Classes)
              </Option>
            )}
          </Select>
        </div>

        {relation === 'newObjectProperty' && (
          <>
            <div className="canvas-dialog-field">
              <Label required for="edge-prop-curie">
                Property CURIE or Local Name
              </Label>
              <Input
                id="edge-prop-curie"
                placeholder={`${defaultPrefix}:dependsOn`}
                value={propName}
                onInput={(e) => {
                  setPropName(e.target.value);
                  setErrorMsg(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSubmit();
                }}
              />
            </div>

            <div className="canvas-dialog-field">
              <Label for="edge-prop-label">Label (rdfs:label)</Label>
              <Input
                id="edge-prop-label"
                placeholder="depends on"
                value={propLabel}
                onInput={(e) => setPropLabel(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSubmit();
                }}
              />
            </div>

            <div className="edge-dialog-checkboxes">
              <CheckBox
                text="Symmetric (↔ owl:SymmetricProperty)"
                checked={isSymmetric}
                onChange={(e) => setIsSymmetric(Boolean(e.target.checked))}
              />
              <CheckBox
                text="Functional (1 owl:FunctionalProperty)"
                checked={isFunctional}
                onChange={(e) => setIsFunctional(Boolean(e.target.checked))}
              />
            </div>
          </>
        )}

        {relation === 'existingObjectProperty' && (() => {
          const selectedExisting = objectProperties.find((p) => p.iri === existingPropIri);
          const hasExistingEndpoints = Boolean(
            selectedExisting &&
              (selectedExisting.domains.length > 0 || selectedExisting.ranges.length > 0)
          );
          return (
            <>
              <div className="canvas-dialog-field">
                <Label required for="edge-existing-prop">
                  Existing Object Property
                </Label>
                <Select
                  id="edge-existing-prop"
                  onChange={(e) => {
                    setExistingPropIri(e.detail.selectedOption?.dataset.iri || '');
                  }}
                >
                  {objectProperties.map((p) => (
                    <Option key={p.iri} data-iri={p.iri} selected={existingPropIri === p.iri}>
                      {p.curie} — {p.label}
                    </Option>
                  ))}
                </Select>
              </div>
              {hasExistingEndpoints && (
                <MessageStrip design="Critical" hideCloseButton data-testid="extend-prop-union-warning">
                  Extending {selectedExisting?.curie} merges domains and ranges via{' '}
                  <code>owl:unionOf</code>, which connects every domain × range pair. Create a new
                  ObjectProperty instead if you only want {sourceCurie} → {targetCurie}.
                </MessageStrip>
              )}
            </>
          );
        })()}
      </div>
    </Dialog>
  );
}
