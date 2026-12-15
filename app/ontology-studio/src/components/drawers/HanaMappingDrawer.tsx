import { useCallback, useEffect, useMemo, useState } from 'react';
import { Bar } from '@ui5/webcomponents-react/Bar';
import { BusyIndicator } from '@ui5/webcomponents-react/BusyIndicator';
import { Button } from '@ui5/webcomponents-react/Button';
import { Dialog } from '@ui5/webcomponents-react/Dialog';
import { Icon } from '@ui5/webcomponents-react/Icon';
import { Input } from '@ui5/webcomponents-react/Input';
import { Label } from '@ui5/webcomponents-react/Label';
import { MessageStrip } from '@ui5/webcomponents-react/MessageStrip';
import { Option } from '@ui5/webcomponents-react/Option';
import { Select } from '@ui5/webcomponents-react/Select';
import { Tag } from '@ui5/webcomponents-react/Tag';
import { Text } from '@ui5/webcomponents-react/Text';
import { TextArea } from '@ui5/webcomponents-react/TextArea';
import addIcon from '@ui5/webcomponents-icons/dist/add.js';
import editIcon from '@ui5/webcomponents-icons/dist/edit.js';
import deleteIcon from '@ui5/webcomponents-icons/dist/delete.js';
import refreshIcon from '@ui5/webcomponents-icons/dist/refresh.js';
import searchIcon from '@ui5/webcomponents-icons/dist/search.js';
import acceptIcon from '@ui5/webcomponents-icons/dist/accept.js';
import declineIcon from '@ui5/webcomponents-icons/dist/decline.js';
import databaseIcon from '@ui5/webcomponents-icons/dist/database.js';
import { compactIri, expandIri } from '@tutorials/ontology/constants.js';
import {
  fetchIntrospectHanaMappingTargets,
  type HanaMappingTarget,
  type OntologyMappingKind,
  type OntologyTableMappingDto,
} from '../../api/ontology-api';
import { useOntologyStore } from '../../store/useOntologyStore';

export interface HanaMappingDrawerProps {
  open: boolean;
  classIri: string | null;
  onClose: () => void;
}

const MAPPING_KIND_META: Record<
  OntologyMappingKind,
  { label: string; design: 'Positive' | 'Information' | 'Critical'; colorScheme: string; order: number }
> = {
  PRIMARY_TABLE: { label: 'PRIMARY_TABLE', design: 'Positive', colorScheme: '8', order: 0 },
  LEFT_JOIN_ENRICHMENT: {
    label: 'LEFT_JOIN_ENRICHMENT',
    design: 'Information',
    colorScheme: '6',
    order: 1,
  },
  JOIN_EDGE: { label: 'JOIN_EDGE', design: 'Critical', colorScheme: '1', order: 2 },
};

interface MappingFormState {
  mappingId?: string;
  subjectClassIri: string;
  predicateIri: string;
  mappingKind: OntologyMappingKind;
  cdsEntityName: string;
  hanaTableName: string;
  keyColumn: string;
  valueColumn: string;
  uriTemplate: string;
  projectionModule: string;
  notes: string;
}

function emptyFormState(defaultClassIri: string): MappingFormState {
  return {
    subjectClassIri: defaultClassIri,
    predicateIri: '',
    mappingKind: 'PRIMARY_TABLE',
    cdsEntityName: '',
    hanaTableName: '',
    keyColumn: 'SLUG',
    valueColumn: '',
    uriTemplate: '',
    projectionModule: '',
    notes: '',
  };
}

export default function HanaMappingDrawer({
  open,
  classIri,
  onClose,
}: HanaMappingDrawerProps) {
  const classes = useOntologyStore((s) => s.classes);
  const objectProperties = useOntologyStore((s) => s.objectProperties);
  const datatypeProperties = useOntologyStore((s) => s.datatypeProperties);
  const prefixes = useOntologyStore((s) => s.prefixes);
  const tableMappings = useOntologyStore((s) => s.tableMappings);
  const mode = useOntologyStore((s) => s.mode);
  const session = useOntologyStore((s) => s.session);
  const upsertTableMapping = useOntologyStore((s) => s.upsertTableMapping);
  const deleteTableMapping = useOntologyStore((s) => s.deleteTableMapping);

  const canAdminEdit = mode === 'admin' && session.canEditOntology;

  const [scope, setScope] = useState<'class' | 'all'>(classIri ? 'class' : 'all');
  const [searchQuery, setSearchQuery] = useState('');

  // Admin editor state
  const [editorOpen, setEditorOpen] = useState(false);
  const [form, setForm] = useState<MappingFormState>(() =>
    emptyFormState(classIri || classes[0]?.iri || '')
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // HANA/CDS introspection targets (loaded on demand for Admins)
  const [targets, setTargets] = useState<HanaMappingTarget[]>([]);
  const [targetsLoaded, setTargetsLoaded] = useState(false);
  const [loadingTargets, setLoadingTargets] = useState(false);
  const [targetsError, setTargetsError] = useState<string | null>(null);
  const [entityFilter, setEntityFilter] = useState('');

  useEffect(() => {
    if (open) {
      setScope(classIri ? 'class' : 'all');
      setSearchQuery('');
      setEditorOpen(false);
      setFormError(null);
      setConfirmDeleteId(null);
    }
  }, [open, classIri]);

  const loadTargets = useCallback(async () => {
    if (!canAdminEdit) return;
    setLoadingTargets(true);
    setTargetsError(null);
    try {
      const list = await fetchIntrospectHanaMappingTargets();
      setTargets(list);
      setTargetsLoaded(true);
    } catch (err) {
      setTargetsError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingTargets(false);
    }
  }, [canAdminEdit]);

  const classCurie = classIri ? compactIri(classIri, prefixes) : '';

  const scopedMappings = useMemo(() => {
    const base =
      scope === 'class' && classIri
        ? tableMappings.filter((m) => m.subjectClassIri === classIri)
        : tableMappings;

    const q = searchQuery.trim().toLowerCase();
    const filtered = !q
      ? base
      : base.filter(
          (m) =>
            m.cdsEntityName.toLowerCase().includes(q) ||
            m.hanaTableName.toLowerCase().includes(q) ||
            m.subjectClassIri.toLowerCase().includes(q) ||
            compactIri(m.subjectClassIri, prefixes).toLowerCase().includes(q) ||
            (m.predicateIri && m.predicateIri.toLowerCase().includes(q)) ||
            (m.projectionModule && m.projectionModule.toLowerCase().includes(q)) ||
            (m.notes && m.notes.toLowerCase().includes(q))
        );

    return [...filtered].sort((a, b) => {
      const clsCmp = a.subjectClassIri.localeCompare(b.subjectClassIri);
      if (clsCmp !== 0) return clsCmp;
      const ordA = MAPPING_KIND_META[a.mappingKind as OntologyMappingKind]?.order ?? 9;
      const ordB = MAPPING_KIND_META[b.mappingKind as OntologyMappingKind]?.order ?? 9;
      if (ordA !== ordB) return ordA - ordB;
      return a.cdsEntityName.localeCompare(b.cdsEntityName);
    });
  }, [scope, classIri, tableMappings, searchQuery, prefixes]);

  // Group mappings by subjectClassIri to visualize multi-table lineage cleanly (#3480)
  const groupedByClass = useMemo(() => {
    const map = new Map<string, OntologyTableMappingDto[]>();
    for (const m of scopedMappings) {
      const list = map.get(m.subjectClassIri) || [];
      list.push(m);
      map.set(m.subjectClassIri, list);
    }
    return [...map.entries()];
  }, [scopedMappings]);

  const filteredTargets = useMemo(() => {
    const q = entityFilter.trim().toLowerCase();
    if (!q) return targets;
    return targets.filter(
      (t) =>
        t.cdsEntityName.toLowerCase().includes(q) ||
        t.hanaTableName.toLowerCase().includes(q)
    );
  }, [targets, entityFilter]);

  const activeTarget = useMemo(
    () => targets.find((t) => t.cdsEntityName === form.cdsEntityName) || null,
    [targets, form.cdsEntityName]
  );

  const allPredicateOptions = useMemo(() => {
    const out: Array<{ iri: string; curie: string; kind: string }> = [];
    for (const op of objectProperties) {
      out.push({ iri: op.iri, curie: op.curie, kind: 'ObjectProperty' });
    }
    for (const dp of datatypeProperties) {
      out.push({ iri: dp.iri, curie: dp.curie, kind: 'DatatypeProperty' });
    }
    return out.sort((a, b) => a.curie.localeCompare(b.curie));
  }, [objectProperties, datatypeProperties]);

  const handleOpenCreateForm = () => {
    const defaultCls = classIri || classes[0]?.iri || '';
    setForm(emptyFormState(defaultCls));
    setFormError(null);
    setEntityFilter('');
    setEditorOpen(true);
    if (!targetsLoaded && !loadingTargets) {
      void loadTargets();
    }
  };

  const handleOpenEditForm = (mapping: OntologyTableMappingDto) => {
    setForm({
      mappingId: mapping.ID,
      subjectClassIri: mapping.subjectClassIri,
      predicateIri: mapping.predicateIri || '',
      mappingKind:
        mapping.mappingKind === 'LEFT_JOIN_ENRICHMENT' || mapping.mappingKind === 'JOIN_EDGE'
          ? mapping.mappingKind
          : 'PRIMARY_TABLE',
      cdsEntityName: mapping.cdsEntityName,
      hanaTableName: mapping.hanaTableName,
      keyColumn: mapping.keyColumn || '',
      valueColumn: mapping.valueColumn || '',
      uriTemplate: mapping.uriTemplate || '',
      projectionModule: mapping.projectionModule || '',
      notes: mapping.notes || '',
    });
    setFormError(null);
    setEntityFilter('');
    setEditorOpen(true);
    if (!targetsLoaded && !loadingTargets) {
      void loadTargets();
    }
  };

  const handleSelectIntrospectedEntity = (entityName: string) => {
    const target = targets.find((t) => t.cdsEntityName === entityName);
    if (!target) {
      setForm((prev) => ({ ...prev, cdsEntityName: entityName }));
      return;
    }
    const slugCol = target.columns.find((c) => c.name.toLowerCase() === 'slug');
    const keyCol = slugCol || target.columns.find((c) => c.isKey) || target.columns[0];
    const valueCol =
      target.columns.find((c) =>
        ['name', 'title', 'alias', 'canonicalname', 'label'].includes(c.name.toLowerCase())
      ) || target.columns.find((c) => !c.isKey);

    setForm((prev) => ({
      ...prev,
      cdsEntityName: target.cdsEntityName,
      hanaTableName: target.hanaTableName,
      keyColumn: keyCol ? keyCol.name.toUpperCase() : prev.keyColumn,
      valueColumn: valueCol ? valueCol.name.toUpperCase() : prev.valueColumn,
    }));
  };

  const handleSubmitForm = async () => {
    setFormError(null);
    const subj = expandIri(form.subjectClassIri.trim(), prefixes);
    if (!subj || (!subj.startsWith('http://') && !subj.startsWith('https://'))) {
      setFormError('Select or enter a valid subjectClassIri.');
      return;
    }
    const predRaw = form.predicateIri.trim();
    const pred = predRaw ? expandIri(predRaw, prefixes) : null;
    if (pred && !pred.startsWith('http://') && !pred.startsWith('https://')) {
      setFormError('predicateIri must be a valid IRI or declared CURIE.');
      return;
    }
    if (!form.cdsEntityName.trim()) {
      setFormError('Select a non-PII CDS Entity from the HANA introspection allowlist.');
      return;
    }

    setIsSubmitting(true);
    const saved = await upsertTableMapping({
      mappingId: form.mappingId,
      subjectClassIri: subj,
      predicateIri: pred,
      mappingKind: form.mappingKind,
      cdsEntityName: form.cdsEntityName.trim(),
      hanaTableName: form.hanaTableName.trim() || undefined,
      keyColumn: form.keyColumn.trim() || undefined,
      valueColumn: form.valueColumn.trim() || undefined,
      uriTemplate: form.uriTemplate.trim() || undefined,
      projectionModule: form.projectionModule.trim() || undefined,
      notes: form.notes.trim() || undefined,
    });
    setIsSubmitting(false);

    if (saved) {
      setEditorOpen(false);
    } else {
      const latestNotice = useOntologyStore.getState().notice;
      setFormError(latestNotice?.text || 'Failed to save HANA table mapping.');
    }
  };

  const handleConfirmDelete = async (mappingId: string) => {
    setIsSubmitting(true);
    const ok = await deleteTableMapping(mappingId);
    setIsSubmitting(false);
    if (ok) {
      setConfirmDeleteId(null);
    }
  };

  return (
    <Dialog
      open={open}
      headerText={
        scope === 'class' && classCurie
          ? `SAP HANA Relational Mapping — ${classCurie}`
          : 'SAP HANA Relational-to-KG Mappings'
      }
      className="studio-drawer-dialog hana-mapping-dialog"
      onClose={onClose}
      footer={
        <Bar
          design="Footer"
          endContent={
            <Button design="Emphasized" onClick={onClose}>
              Close
            </Button>
          }
        />
      }
    >
      <div className="drawer-body" data-testid="hana-mapping-drawer">
        {/* Top Scope & Search Bar */}
        <div className="drawer-toolbar">
          <div className="drawer-toolbar-left">
            {classIri && (
              <div className="canvas-tool-group" role="group" aria-label="Mapping filter scope">
                <button
                  type="button"
                  className={`canvas-seg-btn ${scope === 'class' ? 'canvas-seg-btn-active' : ''}`}
                  aria-pressed={scope === 'class'}
                  data-testid="mapping-scope-class"
                  onClick={() => setScope('class')}
                >
                  {classCurie} ({tableMappings.filter((m) => m.subjectClassIri === classIri).length})
                </button>
                <button
                  type="button"
                  className={`canvas-seg-btn ${scope === 'all' ? 'canvas-seg-btn-active' : ''}`}
                  aria-pressed={scope === 'all'}
                  data-testid="mapping-scope-all"
                  onClick={() => setScope('all')}
                >
                  All Mappings ({tableMappings.length})
                </button>
              </div>
            )}

            <Input
              className="drawer-search-input"
              icon={<Icon name={searchIcon} />}
              placeholder="Search CDS entity, HANA table, predicate, module…"
              value={searchQuery}
              aria-label="Filter HANA table mappings"
              onInput={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          {canAdminEdit && (
            <Button
              design="Emphasized"
              icon={addIcon}
              onClick={handleOpenCreateForm}
              data-testid="add-hana-mapping-btn"
            >
              Add Mapping
            </Button>
          )}
        </div>

        {/* Admin Mapping Editor Form */}
        {canAdminEdit && editorOpen && (
          <div className="mapping-editor-card" data-testid="hana-mapping-editor">
            <div className="mapping-editor-header">
              <span>
                {form.mappingId ? 'Edit HANA Relational Mapping' : 'New HANA Relational Mapping'}
              </span>
              <div className="mapping-editor-header-actions">
                <Button
                  design="Transparent"
                  icon={refreshIcon}
                  disabled={loadingTargets}
                  onClick={() => void loadTargets()}
                >
                  {loadingTargets ? 'Introspecting…' : 'Reload CDS Targets'}
                </Button>
                <Button
                  design="Transparent"
                  icon={declineIcon}
                  aria-label="Close mapping editor"
                  onClick={() => setEditorOpen(false)}
                />
              </div>
            </div>

            {formError && (
              <MessageStrip design="Negative" hideCloseButton>
                {formError}
              </MessageStrip>
            )}

            {targetsError && (
              <MessageStrip design="Critical" hideCloseButton>
                Could not introspect HANA CDS entities: {targetsError}
              </MessageStrip>
            )}

            {loadingTargets && (
              <BusyIndicator active size="S" text="Introspecting non-PII CDS entities…" />
            )}

            <div className="mapping-form-grid">
              <div className="inspector-field">
                <Label required>Subject Class (owl:Class)</Label>
                <Select
                  aria-label="Mapping subject class"
                  data-testid="mapping-subject-select"
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      subjectClassIri: e.detail.selectedOption?.dataset.iri || '',
                    }))
                  }
                >
                  {classes.map((c) => (
                    <Option
                      key={c.iri}
                      data-iri={c.iri}
                      selected={c.iri === form.subjectClassIri}
                    >
                      {c.curie} — {c.label}
                    </Option>
                  ))}
                </Select>
              </div>

              <div className="inspector-field">
                <Label required>Mapping Kind</Label>
                <Select
                  aria-label="Mapping kind"
                  data-testid="mapping-kind-select"
                  onChange={(e) => {
                    const kind = (e.detail.selectedOption?.dataset.kind ||
                      'PRIMARY_TABLE') as OntologyMappingKind;
                    setForm((prev) => ({ ...prev, mappingKind: kind }));
                  }}
                >
                  <Option
                    data-kind="PRIMARY_TABLE"
                    selected={form.mappingKind === 'PRIMARY_TABLE'}
                  >
                    PRIMARY_TABLE — Core entity table
                  </Option>
                  <Option
                    data-kind="LEFT_JOIN_ENRICHMENT"
                    selected={form.mappingKind === 'LEFT_JOIN_ENRICHMENT'}
                  >
                    LEFT_JOIN_ENRICHMENT — Multi-table enrichment
                  </Option>
                  <Option data-kind="JOIN_EDGE" selected={form.mappingKind === 'JOIN_EDGE'}>
                    JOIN_EDGE — Relational edge / link table
                  </Option>
                </Select>
              </div>

              <div className="inspector-field">
                <Label>Predicate IRI (optional, for enrichment/edge)</Label>
                <Select
                  aria-label="Mapping predicate"
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      predicateIri: e.detail.selectedOption?.dataset.iri || '',
                    }))
                  }
                >
                  <Option data-iri="" selected={!form.predicateIri}>
                    (Class Root — no specific predicate)
                  </Option>
                  {allPredicateOptions.map((p) => (
                    <Option
                      key={p.iri}
                      data-iri={p.iri}
                      selected={p.iri === form.predicateIri}
                    >
                      {p.curie} ({p.kind})
                    </Option>
                  ))}
                </Select>
              </div>

              <div className="inspector-field">
                <Label required>CDS Entity (Non-PII Allowlist)</Label>
                {targets.length > 0 && (
                  <Input
                    value={entityFilter}
                    placeholder="Filter introspected CDS entities…"
                    aria-label="Filter CDS entities"
                    onInput={(e) => setEntityFilter(e.target.value)}
                  />
                )}
                <Select
                  aria-label="CDS entity name"
                  data-testid="mapping-cds-entity-select"
                  onChange={(e) =>
                    handleSelectIntrospectedEntity(
                      e.detail.selectedOption?.dataset.entity || ''
                    )
                  }
                >
                  <Option data-entity="" selected={!form.cdsEntityName}>
                    Select CDS Entity…
                  </Option>
                  {filteredTargets.map((t) => (
                    <Option
                      key={t.cdsEntityName}
                      data-entity={t.cdsEntityName}
                      selected={t.cdsEntityName === form.cdsEntityName}
                    >
                      {t.cdsEntityName}
                    </Option>
                  ))}
                  {form.cdsEntityName &&
                    !filteredTargets.some((t) => t.cdsEntityName === form.cdsEntityName) && (
                      <Option data-entity={form.cdsEntityName} selected>
                        {form.cdsEntityName}
                      </Option>
                    )}
                </Select>
              </div>

              <div className="inspector-field">
                <Label>HANA Table Name</Label>
                <Input
                  value={form.hanaTableName}
                  placeholder="COM_SAP_DEVELOPERS_IMS_CONCEPTS"
                  aria-label="HANA table name"
                  onInput={(e) =>
                    setForm((prev) => ({ ...prev, hanaTableName: e.target.value }))
                  }
                />
              </div>

              <div className="inspector-field">
                <Label>Key Column</Label>
                <Input
                  value={form.keyColumn}
                  placeholder="SLUG"
                  aria-label="Key column"
                  onInput={(e) => setForm((prev) => ({ ...prev, keyColumn: e.target.value }))}
                />
                {activeTarget && activeTarget.columns.length > 0 && (
                  <div className="mapping-col-suggestions" aria-label="Key column suggestions">
                    {activeTarget.columns.slice(0, 8).map((col) => (
                      <button
                        key={`k-${col.name}`}
                        type="button"
                        className={`mapping-col-chip ${col.isKey ? 'mapping-col-chip-key' : ''}`}
                        title={`${col.name} (${col.type})${col.isKey ? ' [PK]' : ''}`}
                        onClick={() =>
                          setForm((prev) => ({ ...prev, keyColumn: col.name.toUpperCase() }))
                        }
                      >
                        {col.isKey ? '🔑 ' : ''}
                        {col.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="inspector-field">
                <Label>Value / Join Column Expression</Label>
                <Input
                  value={form.valueColumn}
                  placeholder="NAME or CONCEPT_ID -> ALIAS"
                  aria-label="Value column"
                  onInput={(e) =>
                    setForm((prev) => ({ ...prev, valueColumn: e.target.value }))
                  }
                />
                {activeTarget && activeTarget.columns.length > 0 && (
                  <div className="mapping-col-suggestions" aria-label="Value column suggestions">
                    {activeTarget.columns.slice(0, 8).map((col) => (
                      <button
                        key={`v-${col.name}`}
                        type="button"
                        className="mapping-col-chip"
                        title={`${col.name} (${col.type})`}
                        onClick={() =>
                          setForm((prev) => ({ ...prev, valueColumn: col.name.toUpperCase() }))
                        }
                      >
                        {col.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="inspector-field">
                <Label>URI Template</Label>
                <Input
                  value={form.uriTemplate}
                  placeholder="https://developers.sap.com/kg/concept/{slug}"
                  aria-label="URI template"
                  onInput={(e) =>
                    setForm((prev) => ({ ...prev, uriTemplate: e.target.value }))
                  }
                />
              </div>

              <div className="inspector-field">
                <Label>Projection Code Pointer</Label>
                <Input
                  value={form.projectionModule}
                  placeholder="packages/kg/kg-projection.js#Section17"
                  aria-label="Projection module"
                  onInput={(e) =>
                    setForm((prev) => ({ ...prev, projectionModule: e.target.value }))
                  }
                />
              </div>
            </div>

            <div className="inspector-field">
              <Label>Public-Safe Governance / Filter Notes</Label>
              <TextArea
                rows={2}
                value={form.notes}
                placeholder="Explain public visibility filters, ACTIVE status gates, or k-anonymity thresholds…"
                aria-label="Mapping notes"
                onInput={(e) => setForm((prev) => ({ ...prev, notes: e.target.value }))}
              />
            </div>

            <div className="mapping-editor-footer">
              <Button
                design="Emphasized"
                icon={acceptIcon}
                disabled={isSubmitting}
                onClick={() => void handleSubmitForm()}
                data-testid="save-hana-mapping-btn"
              >
                {isSubmitting ? 'Saving…' : form.mappingId ? 'Update Mapping' : 'Create Mapping'}
              </Button>
              <Button design="Transparent" onClick={() => setEditorOpen(false)}>
                Cancel
              </Button>
            </div>
          </div>
        )}

        {/* Multi-Table Lineage List */}
        {groupedByClass.length === 0 ? (
          <div className="drawer-empty-box" data-testid="hana-mappings-empty">
            <Text>
              No SAP HANA relational mappings found
              {scope === 'class' && classCurie ? ` for ${classCurie}` : ''}.
            </Text>
          </div>
        ) : (
          <div className="mapping-lineage-groups">
            {groupedByClass.map(([subjIri, groupMappings]) => {
              const subjCurie = compactIri(subjIri, prefixes);
              const hasMultiTableEnrichment = groupMappings.length > 1;
              return (
                <div
                  key={subjIri}
                  className="mapping-class-group"
                  data-testid={`mapping-group-${subjCurie}`}
                >
                  <div className="mapping-class-group-header">
                    <div className="mapping-class-group-title">
                      <Icon name={databaseIcon} />
                      <span className="mapping-class-curie">{subjCurie}</span>
                      <Tag design="Neutral" colorScheme="10">
                        {groupMappings.length} table{groupMappings.length === 1 ? '' : 's'}
                      </Tag>
                      {hasMultiTableEnrichment && (
                        <Tag design="Information" colorScheme="6">
                          Multi-Table Enrichment Lineage
                        </Tag>
                      )}
                    </div>
                  </div>

                  <div className="mapping-card-list">
                    {groupMappings.map((m) => {
                      const kindMeta =
                        MAPPING_KIND_META[m.mappingKind as OntologyMappingKind] ||
                        MAPPING_KIND_META.PRIMARY_TABLE;
                      const predCurie = m.predicateIri
                        ? compactIri(m.predicateIri, prefixes)
                        : null;
                      const isConfirmingDel = confirmDeleteId === m.ID;

                      return (
                        <div
                          key={m.ID}
                          className={`mapping-row-card mapping-kind-${m.mappingKind.toLowerCase()}`}
                          data-testid={`mapping-row-${m.ID}`}
                        >
                          <div className="mapping-row-top">
                            <div className="mapping-row-badges">
                              <Tag design={kindMeta.design} colorScheme={kindMeta.colorScheme}>
                                {kindMeta.label}
                              </Tag>
                              {predCurie && (
                                <span className="mapping-pred-pill" title={m.predicateIri || ''}>
                                  predicate: <code>{predCurie}</code>
                                </span>
                              )}
                            </div>

                            {canAdminEdit && (
                              <div className="mapping-row-actions">
                                <Button
                                  design="Transparent"
                                  icon={editIcon}
                                  tooltip="Edit mapping"
                                  aria-label={`Edit mapping ${m.cdsEntityName}`}
                                  data-testid={`edit-mapping-${m.ID}`}
                                  onClick={() => handleOpenEditForm(m)}
                                />
                                {!isConfirmingDel ? (
                                  <Button
                                    design="Transparent"
                                    icon={deleteIcon}
                                    tooltip="Delete mapping"
                                    aria-label={`Delete mapping ${m.cdsEntityName}`}
                                    data-testid={`delete-mapping-${m.ID}`}
                                    onClick={() => setConfirmDeleteId(m.ID)}
                                  />
                                ) : (
                                  <>
                                    <Button
                                      design="Negative"
                                      disabled={isSubmitting}
                                      data-testid={`confirm-delete-mapping-${m.ID}`}
                                      onClick={() => void handleConfirmDelete(m.ID)}
                                    >
                                      Confirm
                                    </Button>
                                    <Button
                                      design="Transparent"
                                      onClick={() => setConfirmDeleteId(null)}
                                    >
                                      Cancel
                                    </Button>
                                  </>
                                )}
                              </div>
                            )}
                          </div>

                          <div className="mapping-row-tables">
                            <div className="mapping-kv">
                              <span className="mapping-kv-label">CDS Entity</span>
                              <code className="mapping-kv-val">{m.cdsEntityName}</code>
                            </div>
                            <div className="mapping-kv">
                              <span className="mapping-kv-label">HANA Table</span>
                              <code className="mapping-kv-val">{m.hanaTableName}</code>
                            </div>
                            {m.keyColumn && (
                              <div className="mapping-kv">
                                <span className="mapping-kv-label">Key Column</span>
                                <code className="mapping-kv-val">{m.keyColumn}</code>
                              </div>
                            )}
                            {m.valueColumn && (
                              <div className="mapping-kv">
                                <span className="mapping-kv-label">Value / Join</span>
                                <code className="mapping-kv-val">{m.valueColumn}</code>
                              </div>
                            )}
                          </div>

                          <div className="mapping-row-meta">
                            {m.uriTemplate && (
                              <div className="mapping-meta-line">
                                <span className="mapping-kv-label">URI Template:</span>{' '}
                                <code>{m.uriTemplate}</code>
                              </div>
                            )}
                            {m.projectionModule && (
                              <div className="mapping-meta-line">
                                <span className="mapping-kv-label">Projection:</span>{' '}
                                <code>{m.projectionModule}</code>
                              </div>
                            )}
                            {m.notes && <p className="mapping-notes">{m.notes}</p>}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Dialog>
  );
}
