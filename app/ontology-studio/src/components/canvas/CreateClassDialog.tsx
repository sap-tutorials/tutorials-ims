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
import { expandIri } from '@tutorials/ontology/constants.js';
import { useOntologyStore } from '../../store/useOntologyStore';
import { findSubjectLine } from '../../editor/turtle-language';

export interface CreateClassDialogProps {
  open: boolean;
  position: { x: number; y: number } | null;
  onClose: () => void;
}

export default function CreateClassDialog({
  open,
  position,
  onClose,
}: CreateClassDialogProps) {
  const prefixes = useOntologyStore((s) => s.prefixes);
  const workspace = useOntologyStore((s) => s.workspace);
  const classes = useOntologyStore((s) => s.classes);
  const applyCommand = useOntologyStore((s) => s.applyCommand);
  const updateLayoutEntry = useOntologyStore((s) => s.updateLayoutEntry);
  const setSelectedIri = useOntologyStore((s) => s.setSelectedIri);
  const requestRevealLine = useOntologyStore((s) => s.requestRevealLine);

  const defaultPrefix = workspace?.defaultPrefix || 'kg';
  const [nameInput, setNameInput] = useState('');
  const [labelInput, setLabelInput] = useState('');
  const [isAbstract, setIsAbstract] = useState(false);
  const [superClassIri, setSuperClassIri] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setNameInput('');
      setLabelInput('');
      setIsAbstract(false);
      setSuperClassIri('');
      setErrorMsg(null);
    }
  }, [open]);

  const handleSubmit = () => {
    const raw = nameInput.trim();
    if (!raw) {
      setErrorMsg('Enter a class name (e.g. DataProduct or kg:DataProduct).');
      return;
    }

    const curieOrIri =
      raw.includes(':') || raw.startsWith('http://') || raw.startsWith('https://')
        ? raw
        : `${defaultPrefix}:${raw.replace(/\s+/g, '')}`;

    const expanded = expandIri(curieOrIri, prefixes);
    if (!expanded || (!expanded.startsWith('http://') && !expanded.startsWith('https://'))) {
      setErrorMsg(
        `Could not expand "${curieOrIri}". Use a declared prefix (e.g. ${defaultPrefix}:MyClass) or full IRI.`
      );
      return;
    }

    if (classes.some((c) => c.iri === expanded)) {
      setErrorMsg(`Class "${curieOrIri}" already exists in this ontology.`);
      return;
    }

    const resolvedLabel =
      labelInput.trim() ||
      (curieOrIri.includes(':') ? curieOrIri.split(':').pop() || curieOrIri : curieOrIri);

    // Run semantic command FIRST and verify `rev` actually advanced before
    // recording pinned coordinates so failed/no-op commands never leave orphan pins.
    const prevRev = useOntologyStore.getState().rev;
    try {
      applyCommand({
        type: 'CREATE_CLASS',
        iri: expanded,
        label: resolvedLabel,
        isAbstract,
        isNodeShape: true,
        ...(superClassIri ? { superClassIri } : {}),
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      return;
    }

    const afterState = useOntologyStore.getState();
    if (afterState.rev === prevRev) {
      setErrorMsg(
        afterState.notice?.text ||
          'Could not create class right now (check editor mode, save status, or Turtle syntax errors).'
      );
      return;
    }

    if (position) {
      updateLayoutEntry(expanded, {
        x: Math.round(position.x),
        y: Math.round(position.y),
        pinned: true,
      });
    }

    setSelectedIri(expanded);
    const line = findSubjectLine(afterState.turtleSource, curieOrIri, expanded);
    requestRevealLine(line, 1);
    onClose();
  };

  return (
    <Dialog
      open={open}
      headerText="Create OWL Class"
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
                Create Class
              </Button>
            </div>
          }
        />
      }
    >
      <div className="canvas-dialog-body">
        {errorMsg && (
          <MessageStrip design="Negative" hideCloseButton>
            {errorMsg}
          </MessageStrip>
        )}

        <div className="canvas-dialog-field">
          <Label required for="create-class-curie">
            Class CURIE or Local Name
          </Label>
          <Input
            id="create-class-curie"
            placeholder={`${defaultPrefix}:DataProduct`}
            value={nameInput}
            onInput={(e) => {
              setNameInput(e.target.value);
              setErrorMsg(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSubmit();
            }}
          />
        </div>

        <div className="canvas-dialog-field">
          <Label for="create-class-label">Label (rdfs:label)</Label>
          <Input
            id="create-class-label"
            placeholder="Data Product"
            value={labelInput}
            onInput={(e) => setLabelInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSubmit();
            }}
          />
        </div>

        <div className="canvas-dialog-field">
          <Label for="create-class-super">Superclass (optional rdfs:subClassOf)</Label>
          <Select
            id="create-class-super"
            onChange={(e) => {
              setSuperClassIri(e.detail.selectedOption?.dataset.iri || '');
            }}
          >
            <Option data-iri="" selected={superClassIri === ''}>
              (None — top-level owl:Class)
            </Option>
            {classes.map((c) => (
              <Option key={c.iri} data-iri={c.iri} selected={superClassIri === c.iri}>
                {c.curie} — {c.label}
              </Option>
            ))}
          </Select>
        </div>

        <CheckBox
          text="Abstract base class (kg:isAbstract true)"
          checked={isAbstract}
          onChange={(e) => setIsAbstract(Boolean(e.target.checked))}
        />

        {position && (
          <div className="canvas-dialog-hint">
            Placed &amp; pinned at canvas coordinates ({Math.round(position.x)},{' '}
            {Math.round(position.y)}).
          </div>
        )}
      </div>
    </Dialog>
  );
}
