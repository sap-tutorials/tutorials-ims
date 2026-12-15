import { useEffect, useMemo, useState } from 'react';
import { Bar } from '@ui5/webcomponents-react/Bar';
import { Button } from '@ui5/webcomponents-react/Button';
import { Dialog } from '@ui5/webcomponents-react/Dialog';
import { Input } from '@ui5/webcomponents-react/Input';
import { MessageStrip } from '@ui5/webcomponents-react/MessageStrip';
import { Text } from '@ui5/webcomponents-react/Text';
import addIcon from '@ui5/webcomponents-icons/dist/add.js';
import deleteIcon from '@ui5/webcomponents-icons/dist/delete.js';
import { validatePrefixesMap, PN_PREFIX_RE, IRI_RE } from '@tutorials/ontology/constants.js';
import { useOntologyStore } from '../store/useOntologyStore';

export interface PrefixRow {
  id: string;
  prefix: string;
  namespaceIri: string;
}

export interface PrefixManagerDialogProps {
  open: boolean;
  onClose: () => void;
}

export function validatePrefixRows(rows: PrefixRow[]): {
  valid: boolean;
  error: string | null;
  prefixes: Record<string, string>;
} {
  const seen = new Set<string>();
  const map: Record<string, string> = {};

  for (const row of rows) {
    const p = row.prefix.trim();
    const ns = row.namespaceIri.trim();
    if (!PN_PREFIX_RE.test(p)) {
      return {
        valid: false,
        error: `Invalid Turtle prefix "${p}". Must start with a letter and contain only [A-Za-z0-9._-].`,
        prefixes: {},
      };
    }
    if (seen.has(p)) {
      return {
        valid: false,
        error: `Duplicate prefix "${p}:". Each prefix key must be unique.`,
        prefixes: {},
      };
    }
    if (!IRI_RE.test(ns) || /[\s<>"{}|^`\\]/.test(ns)) {
      return {
        valid: false,
        error: `Invalid namespace IRI for "${p}:": "${ns}". Must be an http(s):// or urn: IRI.`,
        prefixes: {},
      };
    }
    seen.add(p);
    map[p] = ns;
  }

  try {
    const clean = validatePrefixesMap(map);
    return { valid: true, error: null, prefixes: clean };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      prefixes: {},
    };
  }
}

export default function PrefixManagerDialog({ open, onClose }: PrefixManagerDialogProps) {
  const prefixes = useOntologyStore((s) => s.prefixes);
  const updatePrefixes = useOntologyStore((s) => s.updatePrefixes);
  const mode = useOntologyStore((s) => s.mode);

  const [rows, setRows] = useState<PrefixRow[]>([]);

  useEffect(() => {
    if (!open) return;
    setRows(
      Object.entries(prefixes).map(([prefix, namespaceIri], idx) => ({
        id: `p-${idx}-${prefix}`,
        prefix,
        namespaceIri,
      }))
    );
  }, [open, prefixes]);

  const validation = useMemo(() => validatePrefixRows(rows), [rows]);

  const handleRowChange = (id: string, field: 'prefix' | 'namespaceIri', value: string) => {
    setRows((prev) =>
      prev.map((r) => (r.id === id ? { ...r, [field]: value } : r))
    );
  };

  const handleAddRow = () => {
    setRows((prev) => [
      ...prev,
      {
        id: `p-new-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        prefix: '',
        namespaceIri: 'https://',
      },
    ]);
  };

  const handleDeleteRow = (id: string) => {
    setRows((prev) => prev.filter((r) => r.id !== id));
  };

  const handleApply = () => {
    if (!validation.valid) return;
    updatePrefixes(validation.prefixes);
    onClose();
  };

  return (
    <Dialog
      open={open}
      headerText="Prefix Manager (@prefix)"
      onClose={onClose}
      className="prefix-manager-dialog"
      footer={
        <Bar
          design="Footer"
          endContent={
            <div className="dialog-footer-actions">
              <Button design="Transparent" onClick={onClose}>
                Cancel
              </Button>
              <Button
                design="Emphasized"
                disabled={!validation.valid || rows.length === 0}
                onClick={handleApply}
              >
                {mode === 'public' ? 'Apply in Local Sandbox' : 'Apply Prefixes'}
              </Button>
            </div>
          }
        />
      }
    >
      <div className="prefix-dialog-body">
        <Text className="prefix-dialog-intro">
          Manage Turtle 1.1 namespace prefixes. All keys and namespace IRIs are validated against
          Turtle PN_PREFIX and safe IRI rules before serialization.
        </Text>

        {validation.error && (
          <MessageStrip design="Negative" hideCloseButton>
            {validation.error}
          </MessageStrip>
        )}

        <div className="prefix-table">
          <div className="prefix-table-header">
            <span>Prefix</span>
            <span>Namespace IRI</span>
            <span aria-hidden="true" />
          </div>
          {rows.map((row) => (
            <div key={row.id} className="prefix-table-row">
              <Input
                value={row.prefix}
                placeholder="kg"
                aria-label="Prefix key"
                onInput={(e) => handleRowChange(row.id, 'prefix', e.target.value)}
              />
              <Input
                value={row.namespaceIri}
                placeholder="https://developers.sap.com/kg/"
                aria-label="Namespace IRI"
                onInput={(e) => handleRowChange(row.id, 'namespaceIri', e.target.value)}
              />
              <Button
                design="Transparent"
                icon={deleteIcon}
                tooltip="Remove prefix"
                aria-label={`Remove prefix ${row.prefix || 'empty'}`}
                onClick={() => handleDeleteRow(row.id)}
              />
            </div>
          ))}
        </div>

        <div className="prefix-dialog-toolbar">
          <Button design="Default" icon={addIcon} onClick={handleAddRow}>
            Add Prefix
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
