import { useCallback, useEffect, useMemo, useState } from 'react';
import { Bar } from '@ui5/webcomponents-react/Bar';
import { Button } from '@ui5/webcomponents-react/Button';
import { Dialog } from '@ui5/webcomponents-react/Dialog';
import { Input } from '@ui5/webcomponents-react/Input';
import { MessageStrip } from '@ui5/webcomponents-react/MessageStrip';
import { Option } from '@ui5/webcomponents-react/Option';
import { Select } from '@ui5/webcomponents-react/Select';
import { Tag } from '@ui5/webcomponents-react/Tag';
import '@ui5/webcomponents-icons/dist/add.js';
import '@ui5/webcomponents-icons/dist/delete.js';
import '@ui5/webcomponents-icons/dist/edit.js';
import '@ui5/webcomponents-icons/dist/nav-back.js';
import '@ui5/webcomponents-icons/dist/refresh.js';
import '@ui5/webcomponents-icons/dist/search.js';
import '@ui5/webcomponents-icons/dist/value-help.js';
import '@ui5/webcomponents-icons/dist/full-screen.js';
import '@ui5/webcomponents-icons/dist/exit-full-screen.js';
import '@ui5/webcomponents-icons/dist/upload.js';
import type {
  SapMessageItem,
  ServiceActionInfo,
  ServiceEntityInfo,
  ServiceFieldInfo,
  UiActionAnnotation,
  UiFieldAnnotation,
  ValueHelpDef,
} from '../types/playground';
import {
  buildODataSearchQuery,
  extractODataEtag,
  parseCsdlMetadata,
  parseSapMessagesHeader,
  type CsdlOperation,
  type ParsedCsdlMetadata,
} from '../lib/ide-helpers';
import { wasmClient } from '../lib/wasm-client';
import { usePlaygroundStore } from '../store/usePlaygroundStore';

interface RowFeatureFlags {
  update?: boolean;
  delete?: boolean;
  actions?: Record<string, boolean>;
}

interface ODataRow extends Record<string, unknown> {
  IsActiveEntity?: boolean;
  HasActiveEntity?: boolean;
  HasDraftEntity?: boolean;
  '@odata.etag'?: string;
  '@sap.features'?: RowFeatureFlags;
}

interface ValidationDetail {
  code?: string;
  message: string;
  target?: string;
}

function normId(s: string): string {
  return s.replace(/_/g, '').toUpperCase();
}

function humanizeFieldName(name: string): string {
  return name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .trim();
}

function getRowValue(row: ODataRow, field: ServiceFieldInfo): unknown {
  if (field.jsonName in row) return row[field.jsonName];
  if (field.displayName in row) return row[field.displayName];
  const target = normId(field.name);
  for (const [k, v] of Object.entries(row)) {
    if (normId(k) === target) return v;
  }
  return '';
}

function getRowValueByName(row: ODataRow, rawName: string): string {
  if (rawName in row && row[rawName] != null) return String(row[rawName]);
  const target = normId(rawName);
  for (const [k, v] of Object.entries(row)) {
    if (normId(k) === target && v != null) return String(v);
  }
  return '';
}

function buildKeyPredicate(ent: ServiceEntityInfo, row: ODataRow): string {
  const keyInfos = (ent.fields ?? []).filter((f) => f.isKey);
  const parts: string[] = [];
  if (keyInfos.length > 0) {
    for (const kf of keyInfos) {
      const val = String(getRowValue(row, kf) ?? '').replace(/'/g, "''");
      parts.push(`${kf.displayName}='${val}'`);
    }
  } else if (ent.keys.length > 0) {
    for (const k of ent.keys) {
      const val = getRowValueByName(row, k).replace(/'/g, "''");
      parts.push(`${k}='${val}'`);
    }
  }
  if (ent.withDraft) {
    const isActive = row.IsActiveEntity !== false;
    parts.push(`IsActiveEntity=${isActive ? 'true' : 'false'}`);
  }
  return `(${parts.join(',')})`;
}

function rowUid(ent: ServiceEntityInfo, row: ODataRow): string {
  return buildKeyPredicate(ent, row);
}

function statusTagDesign(codeOrText: string): 'Positive' | 'Information' | 'Negative' | 'Neutral' {
  const u = codeOrText.trim().toUpperCase();
  if (u === 'A' || u === 'ACCEPTED' || u === 'APPROVED' || u === 'B' || u === 'BOOKED') {
    return 'Positive';
  }
  if (u === 'O' || u === 'OPEN' || u === 'N' || u === 'NEW') return 'Information';
  if (u === 'X' || u === 'REJECTED' || u === 'CANCELLED') return 'Negative';
  return 'Neutral';
}

function severityDesign(sev: 1 | 2 | 3 | 4): 'Positive' | 'Information' | 'Critical' | 'Negative' {
  if (sev === 1) return 'Positive';
  if (sev === 3) return 'Critical';
  if (sev === 4) return 'Negative';
  return 'Information';
}

function severityLabel(sev: 1 | 2 | 3 | 4): string {
  if (sev === 1) return 'Success';
  if (sev === 3) return 'Warning';
  if (sev === 4) return 'Error';
  return 'Info';
}

function isActionEnabled(row: ODataRow | null, actionName: string): boolean {
  if (!row) return false;
  const actions = row['@sap.features']?.actions;
  if (!actions) return true;
  const up = actionName.toUpperCase();
  for (const [k, v] of Object.entries(actions)) {
    if (k.toUpperCase() === up) return v;
  }
  return true;
}

function parseODataError(body: string): { summary: string; details: ValidationDetail[] } {
  try {
    const parsed = JSON.parse(body) as {
      error?: { message?: string; details?: ValidationDetail[] };
    };
    const summary = parsed.error?.message || 'Request failed';
    const details = Array.isArray(parsed.error?.details)
      ? parsed.error.details
      : [{ message: summary }];
    return { summary, details };
  } catch {
    return { summary: body || 'Request failed', details: [{ message: body || 'Request failed' }] };
  }
}

function formatODataFunctionParams(
  params: Array<{ name: string; type: string }>,
  values: Record<string, string>
): string {
  if (params.length === 0) return '()';
  const parts = params.map((p) => {
    const raw = (values[p.name] ?? '').trim();
    if (p.type === 'Edm.Int32' || p.type === 'Edm.Int64' || p.type === 'Edm.Decimal') {
      const n = Number(raw);
      return `${p.name}=${Number.isFinite(n) && raw !== '' ? n : 0}`;
    }
    if (p.type === 'Edm.Boolean') {
      return `${p.name}=${raw.toLowerCase() === 'true' ? 'true' : 'false'}`;
    }
    return `${p.name}='${raw.replace(/'/g, "''")}'`;
  });
  return `(${parts.join(',')})`;
}

export function FioriPreview() {
  const files = usePlaygroundStore((s) => s.files);
  const publishedProgramId = usePlaygroundStore((s) => s.publishedProgramId);
  const publishedServices = usePlaygroundStore((s) => s.publishedServices);
  const fioriPreviewTarget = usePlaygroundStore((s) => s.fioriPreviewTarget);
  const serviceRoles = usePlaygroundStore((s) => s.serviceRoles);
  const runtimeUser = usePlaygroundStore((s) => s.runtimeUser);
  const runtimeDate = usePlaygroundStore((s) => s.runtimeDate);
  const runtimeTimezone = usePlaygroundStore((s) => s.runtimeTimezone);
  const publishServices = usePlaygroundStore((s) => s.publishServices);
  const openFioriPreview = usePlaygroundStore((s) => s.openFioriPreview);
  const setActiveOutputTab = usePlaygroundStore((s) => s.setActiveOutputTab);
  const setToastMessage = usePlaygroundStore((s) => s.setToastMessage);
  const loadStarter = usePlaygroundStore((s) => s.loadStarter);

  const activeService = useMemo(() => {
    if (!publishedServices.length) return null;
    if (fioriPreviewTarget) {
      return (
        publishedServices.find((s) => s.name === fioriPreviewTarget.serviceName) ||
        publishedServices[0]
      );
    }
    return publishedServices[0];
  }, [publishedServices, fioriPreviewTarget]);

  const activeEntity: ServiceEntityInfo | null = useMemo(() => {
    if (!activeService || !activeService.entities.length) return null;
    if (fioriPreviewTarget) {
      return (
        activeService.entities.find((e) => e.alias === fioriPreviewTarget.entityAlias) ||
        activeService.entities[0]
      );
    }
    return activeService.entities[0];
  }, [activeService, fioriPreviewTarget]);

  const [fullscreen, setFullscreen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [rows, setRows] = useState<ODataRow[]>([]);
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [searchText, setSearchText] = useState('');
  const [filterValues, setFilterValues] = useState<Record<string, string>>({});
  const [editingStatusFilter, setEditingStatusFilter] = useState<'all' | 'draft' | 'active'>('all');

  // CSDL $metadata (used for Deep Insert child compositions, RAP Functions & Static Actions)
  const [csdlMeta, setCsdlMeta] = useState<ParsedCsdlMetadata | null>(null);

  // ETag concurrency tracking & 412 conflict banner
  const [entityEtags, setEntityEtags] = useState<Record<string, string>>({});
  const [concurrencyConflict, setConcurrencyConflict] = useState<{
    message: string;
    targetRow: ODataRow | null;
  } | null>(null);

  // `sap-messages` HTTP header banner + expandable popover
  const [sapMessages, setSapMessages] = useState<SapMessageItem[]>([]);
  const [sapMessagesExpanded, setSapMessagesExpanded] = useState(false);

  // Object Page state + Deep Insert child rows for new entity creation
  const [openRow, setOpenRow] = useState<ODataRow | null>(null);
  const [isCreatingNew, setIsCreatingNew] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [formDraft, setFormDraft] = useState<Record<string, string>>({});
  const [deepInsertChildren, setDeepInsertChildren] = useState<
    Record<string, Array<Record<string, string>>>
  >({});
  const [validationErrors, setValidationErrors] = useState<ValidationDetail[]>([]);
  const [bannerInfo, setBannerInfo] = useState<string | null>(null);

  // Action / RAP Function Parameter Dialog state
  const [pendingAction, setPendingAction] = useState<{
    kind: 'bound-action' | 'static-action' | 'bound-function' | 'static-function';
    name: string;
    label: string;
    params: Array<{ name: string; displayName: string; edmType: string }>;
    targetRow?: ODataRow;
  } | null>(null);
  const [actionParamValues, setActionParamValues] = useState<Record<string, string>>({});

  // Value Help Dialog state
  const [vhModal, setVhModal] = useState<{
    field: ServiceFieldInfo;
    def: ValueHelpDef;
    columns: string[];
    rows: string[][];
    filter: string;
  } | null>(null);

  const roles = useMemo(
    () =>
      serviceRoles
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    [serviceRoles]
  );

  // Merge ServiceFieldInfo with DDLX/DDLS UiFieldAnnotation
  const uiAnnotMap = useMemo(() => {
    const map = new Map<string, UiFieldAnnotation>();
    for (const f of activeEntity?.uiMetadata?.fields ?? []) {
      map.set(f.fieldUpper, f);
    }
    return map;
  }, [activeEntity]);

  const allFields = useMemo(() => activeEntity?.fields ?? [], [activeEntity]);

  const lineItemColumns = useMemo(() => {
    if (!allFields.length) return [];
    const annotated = allFields
      .map((f) => ({ field: f, ui: uiAnnotMap.get(f.name) }))
      .filter((x) => !x.ui?.hidden && x.ui?.lineItemPosition != null)
      .sort((a, b) => (a.ui?.lineItemPosition ?? 999) - (b.ui?.lineItemPosition ?? 999));
    if (annotated.length > 0) return annotated;
    return allFields
      .map((f) => ({ field: f, ui: uiAnnotMap.get(f.name) }))
      .filter((x) => !x.ui?.hidden)
      .slice(0, 7);
  }, [allFields, uiAnnotMap]);

  const selectionFields = useMemo(() => {
    return allFields
      .map((f) => ({ field: f, ui: uiAnnotMap.get(f.name) }))
      .filter((x) => x.ui?.selectionFieldPosition != null)
      .sort(
        (a, b) =>
          (a.ui?.selectionFieldPosition ?? 999) - (b.ui?.selectionFieldPosition ?? 999)
      );
  }, [allFields, uiAnnotMap]);

  const identificationFields = useMemo(() => {
    if (!allFields.length) return [];
    const annotated = allFields
      .map((f) => ({ field: f, ui: uiAnnotMap.get(f.name) }))
      .filter((x) => !x.ui?.hidden && x.ui?.identificationPosition != null)
      .sort(
        (a, b) =>
          (a.ui?.identificationPosition ?? 999) - (b.ui?.identificationPosition ?? 999)
      );
    if (annotated.length > 0) return annotated;
    return allFields
      .map((f) => ({ field: f, ui: uiAnnotMap.get(f.name) }))
      .filter((x) => !x.ui?.hidden);
  }, [allFields, uiAnnotMap]);

  // Extract CSDL EntityType, child compositions, static actions, and RAP functions
  const activeCsdlEntityType = useMemo(() => {
    if (!csdlMeta || !activeEntity) return null;
    const set = csdlMeta.entitySets.find(
      (es) => es.name.toLowerCase() === activeEntity.alias.toLowerCase()
    );
    const targetTypeName = set?.entityType || `${activeEntity.alias}Type`;
    return (
      csdlMeta.entityTypes.find(
        (et) => et.name.toLowerCase() === targetTypeName.toLowerCase()
      ) || null
    );
  }, [csdlMeta, activeEntity]);

  const childCompositions = useMemo(() => {
    if (!csdlMeta || !activeCsdlEntityType) return [];
    return activeCsdlEntityType.navigationProperties
      .filter((nav) => nav.isCollection)
      .map((nav) => {
        const childType = csdlMeta.entityTypes.find(
          (et) => et.name.toLowerCase() === nav.targetType.toLowerCase()
        );
        const childProps = (childType?.properties ?? []).filter(
          (p) => !activeCsdlEntityType.keys.includes(p.name)
        );
        return { nav, childProps };
      });
  }, [csdlMeta, activeCsdlEntityType]);

  const staticActions = useMemo<CsdlOperation[]>(() => {
    if (!csdlMeta || !activeCsdlEntityType) return [];
    return csdlMeta.actions.filter(
      (a) =>
        a.isCollectionBound &&
        a.bindingEntityType?.toLowerCase() === activeCsdlEntityType.name.toLowerCase()
    );
  }, [csdlMeta, activeCsdlEntityType]);

  const rapFunctions = useMemo<CsdlOperation[]>(() => {
    if (!csdlMeta || !activeCsdlEntityType) return [];
    return csdlMeta.functions.filter(
      (f) =>
        !f.isBound ||
        f.bindingEntityType?.toLowerCase() === activeCsdlEntityType.name.toLowerCase()
    );
  }, [csdlMeta, activeCsdlEntityType]);

  const listActions = useMemo<UiActionAnnotation[]>(() => {
    const staticNames = new Set(staticActions.map((a) => a.name.toUpperCase()));
    const out: UiActionAnnotation[] = [];
    for (const f of activeEntity?.uiMetadata?.fields ?? []) {
      for (const a of f.lineItemActions ?? []) {
        if (
          !staticNames.has(a.dataAction.toUpperCase()) &&
          !out.some((x) => x.dataAction.toUpperCase() === a.dataAction.toUpperCase())
        ) {
          out.push(a);
        }
      }
    }
    if (out.length === 0 && activeEntity?.actionDefs) {
      for (const a of activeEntity.actionDefs) {
        if (!staticNames.has(a.name.toUpperCase()) && !a.isStatic) {
          out.push({ dataAction: a.name, label: humanizeFieldName(a.name), position: 100 });
        }
      }
    }
    return out.sort((a, b) => a.position - b.position);
  }, [activeEntity, staticActions]);

  const objectPageActions = useMemo<UiActionAnnotation[]>(() => {
    const out: UiActionAnnotation[] = [];
    for (const f of activeEntity?.uiMetadata?.fields ?? []) {
      for (const a of f.identificationActions ?? []) {
        if (!out.some((x) => x.dataAction.toUpperCase() === a.dataAction.toUpperCase())) {
          out.push(a);
        }
      }
    }
    if (out.length === 0) return listActions;
    return out.sort((a, b) => a.position - b.position);
  }, [activeEntity, listActions]);

  const recordEtags = useCallback(
    (items: ODataRow[], respHeaders?: Record<string, string>) => {
      if (!activeEntity) return;
      setEntityEtags((prev) => {
        const next = { ...prev };
        for (const r of items) {
          const etag = extractODataEtag(r, items.length === 1 ? respHeaders : undefined);
          if (etag) {
            next[rowUid(activeEntity, r)] = etag;
          }
        }
        return next;
      });
    },
    [activeEntity]
  );

  const callOdata = useCallback(
    async (
      method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
      path: string,
      body?: Record<string, unknown>,
      query?: Record<string, string>,
      extraHeaders?: Record<string, string>
    ) => {
      if (publishedProgramId === null || !activeService) return null;
      const headers: Record<string, string> = {
        ...(method === 'POST' || method === 'PATCH' ? { 'Content-Type': 'application/json' } : {}),
        ...(extraHeaders ?? {}),
      };
      const { data } = await wasmClient.handleOdata({
        programId: publishedProgramId,
        serviceName: activeService.name,
        roles,
        context: {
          uname: runtimeUser || undefined,
          datum: runtimeDate || undefined,
          timezone: runtimeTimezone || undefined,
          roles,
        },
        request: {
          method,
          path,
          query: query ?? {},
          headers,
          body: body ? JSON.stringify(body) : '',
        },
      });
      if (data.dirtyTables) {
        usePlaygroundStore.setState({ dirtyTables: data.dirtyTables });
      }
      const res = data.result ?? null;
      if (res && res.response.status >= 200 && res.response.status < 300) {
        const msgs = parseSapMessagesHeader(res.response.headers);
        if (msgs.length > 0) {
          setSapMessages(msgs);
        }
      }
      return res;
    },
    [publishedProgramId, activeService, roles, runtimeUser, runtimeDate, runtimeTimezone]
  );

  // Fetch & parse CSDL `$metadata` when activeService publishes
  useEffect(() => {
    if (publishedProgramId === null || !activeService) {
      setCsdlMeta(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      const res = await callOdata('GET', `${activeService.basePath}/$metadata`);
      if (!cancelled && res?.ok && res.response.body) {
        setCsdlMeta(parseCsdlMetadata(res.response.body));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [publishedProgramId, activeService, callOdata]);

  const loadList = useCallback(async () => {
    if (!activeService || !activeEntity || publishedProgramId === null) return;
    setLoading(true);
    try {
      const filters: string[] = [];
      for (const [jsonName, rawVal] of Object.entries(filterValues)) {
        const v = rawVal.trim();
        if (!v) continue;
        filters.push(`contains(${jsonName},'${v.replace(/'/g, "''")}')`);
      }
      if (activeEntity.withDraft && editingStatusFilter === 'draft') {
        filters.push('IsActiveEntity eq false');
      } else if (activeEntity.withDraft && editingStatusFilter === 'active') {
        filters.push('IsActiveEntity eq true');
      }
      const query: Record<string, string> = { $count: 'true' };
      if (filters.length > 0) {
        query.$filter = filters.join(' and ');
      }
      // Send real OData V4 `$search` query parameter on collection GET!
      const odataSearch = buildODataSearchQuery(searchText);
      if (odataSearch) {
        query.$search = odataSearch;
      }
      const res = await callOdata(
        'GET',
        `${activeService.basePath}/${activeEntity.alias}`,
        undefined,
        query
      );
      if (res && res.ok) {
        const parsed = JSON.parse(res.response.body) as { value?: ODataRow[] };
        const loaded = parsed.value ?? [];
        setRows(loaded);
        recordEtags(loaded);
      } else if (res && !res.ok) {
        setValidationErrors(parseODataError(res.response.body).details);
      }
    } finally {
      setLoading(false);
    }
  }, [
    activeService,
    activeEntity,
    publishedProgramId,
    filterValues,
    editingStatusFilter,
    searchText,
    callOdata,
    recordEtags,
  ]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const populateFormFromRow = useCallback(
    (row: ODataRow) => {
      const draft: Record<string, string> = {};
      for (const f of allFields) {
        const raw = getRowValue(row, f);
        draft[f.jsonName] = raw == null ? '' : String(raw);
      }
      setFormDraft(draft);
    },
    [allFields]
  );

  const openObjectPage = (row: ODataRow) => {
    setOpenRow(row);
    setIsCreatingNew(false);
    setDeepInsertChildren({});
    setEditMode(row.IsActiveEntity === false);
    populateFormFromRow(row);
    setValidationErrors([]);
    setConcurrencyConflict(null);
    setBannerInfo(null);
  };

  const etagHeadersFor = (row: ODataRow | null): Record<string, string> => {
    if (!activeEntity || !row) return {};
    const uid = rowUid(activeEntity, row);
    const etag = extractODataEtag(row) || entityEtags[uid];
    return etag ? { 'If-Match': etag } : {};
  };

  const handleHttpFailure = (res: { response: { status: number; body: string } }, row: ODataRow | null) => {
    const err = parseODataError(res.response.body);
    if (res.response.status === 412) {
      setConcurrencyConflict({
        message:
          err.summary ||
          'HTTP 412 Precondition Failed: This entity was modified concurrently (ETag mismatch).',
        targetRow: row,
      });
      return;
    }
    setValidationErrors(err.details);
    setToastMessage(err.summary);
  };

  const handleReloadConflictEntity = async () => {
    if (!activeService || !activeEntity) return;
    const target = concurrencyConflict?.targetRow || openRow;
    setLoading(true);
    try {
      setConcurrencyConflict(null);
      setValidationErrors([]);
      if (target) {
        const pred = buildKeyPredicate(activeEntity, target);
        const res = await callOdata('GET', `${activeService.basePath}/${activeEntity.alias}${pred}`);
        if (res?.ok) {
          const fresh = JSON.parse(res.response.body) as ODataRow;
          recordEtags([fresh], res.response.headers);
          setOpenRow(fresh);
          populateFormFromRow(fresh);
          setBannerInfo('Reloaded latest entity version and refreshed ETag.');
        }
      }
      await loadList();
    } finally {
      setLoading(false);
    }
  };

  const handleCreate = async () => {
    if (!activeService || !activeEntity) return;
    setLoading(true);
    setValidationErrors([]);
    setConcurrencyConflict(null);
    setBannerInfo(null);
    try {
      if (activeEntity.withDraft && childCompositions.length === 0) {
        const res = await callOdata('POST', `${activeService.basePath}/${activeEntity.alias}`, {
          IsActiveEntity: false,
        });
        if (res?.ok) {
          const created = JSON.parse(res.response.body) as ODataRow;
          recordEtags([created], res.response.headers);
          await loadList();
          openObjectPage(created);
          setEditMode(true);
          setToastMessage('Created new Draft instance.');
        } else if (res) {
          handleHttpFailure(res, null);
        }
      } else {
        const blank: ODataRow = { IsActiveEntity: !activeEntity.withDraft };
        setOpenRow(blank);
        setIsCreatingNew(true);
        setDeepInsertChildren({});
        setEditMode(true);
        populateFormFromRow(blank);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleEdit = async () => {
    if (!activeService || !activeEntity || !openRow) return;
    setValidationErrors([]);
    setConcurrencyConflict(null);
    if (!activeEntity.withDraft) {
      setEditMode(true);
      return;
    }
    setLoading(true);
    try {
      const pred = buildKeyPredicate(activeEntity, openRow);
      const res = await callOdata(
        'POST',
        `${activeService.basePath}/${activeEntity.alias}${pred}/draftEdit`,
        {},
        undefined,
        etagHeadersFor(openRow)
      );
      if (res?.ok) {
        const draftRow = JSON.parse(res.response.body) as ODataRow;
        recordEtags([draftRow], res.response.headers);
        setOpenRow(draftRow);
        populateFormFromRow(draftRow);
        setEditMode(true);
        await loadList();
      } else if (res) {
        handleHttpFailure(res, openRow);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleResumeDraft = async (targetRow: ODataRow) => {
    if (!activeService || !activeEntity) return;
    setLoading(true);
    setValidationErrors([]);
    setConcurrencyConflict(null);
    setBannerInfo(null);
    try {
      const pred = buildKeyPredicate(activeEntity, targetRow);
      const res = await callOdata(
        'POST',
        `${activeService.basePath}/${activeEntity.alias}${pred}/draftResume`,
        {},
        undefined,
        etagHeadersFor(targetRow)
      );
      if (res?.ok) {
        const resumed = JSON.parse(res.response.body) as ODataRow;
        recordEtags([resumed], res.response.headers);
        setOpenRow(resumed);
        populateFormFromRow(resumed);
        setEditMode(true);
        setBannerInfo('Draft resumed & re-locked cleanly (draftResume).');
        await loadList();
      } else if (res) {
        handleHttpFailure(res, targetRow);
      }
    } finally {
      setLoading(false);
    }
  };

  const buildWritablePayload = (includeKeysForCreate = false): Record<string, unknown> => {
    const payload: Record<string, unknown> = {};
    for (const f of allFields) {
      if (f.isReadonly) continue;
      if (f.isKey && !includeKeysForCreate) continue;
      if (f.jsonName in formDraft) {
        const raw = formDraft[f.jsonName];
        if (f.isKey && !raw.trim()) continue;
        if (f.edmType === 'Edm.Decimal' || f.edmType === 'Edm.Int32' || f.edmType === 'Edm.Int64') {
          const n = Number(raw);
          payload[f.displayName] = Number.isFinite(n) && raw.trim() !== '' ? n : 0;
        } else {
          payload[f.displayName] = raw;
        }
      }
    }
    if (includeKeysForCreate && childCompositions.length > 0) {
      for (const { nav, childProps } of childCompositions) {
        const childRows = deepInsertChildren[nav.name] ?? [];
        if (childRows.length === 0) continue;
        payload[nav.name] = childRows.map((cr) => {
          const itemObj: Record<string, unknown> = {};
          for (const cp of childProps) {
            const raw = cr[cp.name] ?? '';
            if (cp.type === 'Edm.Decimal' || cp.type === 'Edm.Int32' || cp.type === 'Edm.Int64') {
              const n = Number(raw);
              itemObj[cp.name] = Number.isFinite(n) && raw.trim() !== '' ? n : 0;
            } else {
              itemObj[cp.name] = raw;
            }
          }
          return itemObj;
        });
      }
    }
    return payload;
  };

  const handlePrepareDraft = async () => {
    if (!activeService || !activeEntity || !openRow) return;
    setLoading(true);
    setValidationErrors([]);
    setConcurrencyConflict(null);
    setBannerInfo(null);
    try {
      const pred = buildKeyPredicate(activeEntity, openRow);
      const ifMatch = etagHeadersFor(openRow);
      const patchRes = await callOdata(
        'PATCH',
        `${activeService.basePath}/${activeEntity.alias}${pred}`,
        buildWritablePayload(false),
        undefined,
        ifMatch
      );
      if (patchRes && !patchRes.ok) {
        handleHttpFailure(patchRes, openRow);
        return;
      }
      const prepRes = await callOdata(
        'POST',
        `${activeService.basePath}/${activeEntity.alias}${pred}/draftPrepare`,
        {},
        undefined,
        patchRes?.ok
          ? etagHeadersFor(JSON.parse(patchRes.response.body) as ODataRow)
          : ifMatch
      );
      if (prepRes?.ok) {
        const updated = JSON.parse(prepRes.response.body) as ODataRow;
        recordEtags([updated], prepRes.response.headers);
        setOpenRow(updated);
        populateFormFromRow(updated);
        setBannerInfo('Draft validation passed (0 errors). Ready to Save!');
      } else if (prepRes) {
        handleHttpFailure(prepRes, openRow);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async () => {
    if (!activeService || !activeEntity || !openRow) return;
    setLoading(true);
    setValidationErrors([]);
    setConcurrencyConflict(null);
    setBannerInfo(null);
    try {
      if (activeEntity.withDraft && !isCreatingNew && openRow.IsActiveEntity === false) {
        const payload = buildWritablePayload(false);
        const pred = buildKeyPredicate(activeEntity, openRow);
        const ifMatch = etagHeadersFor(openRow);
        const patchRes = await callOdata(
          'PATCH',
          `${activeService.basePath}/${activeEntity.alias}${pred}`,
          payload,
          undefined,
          ifMatch
        );
        if (patchRes && !patchRes.ok) {
          handleHttpFailure(patchRes, openRow);
          return;
        }
        const actRes = await callOdata(
          'POST',
          `${activeService.basePath}/${activeEntity.alias}${pred}/draftActivate`,
          {},
          undefined,
          patchRes?.ok
            ? etagHeadersFor(JSON.parse(patchRes.response.body) as ODataRow)
            : ifMatch
        );
        if (actRes?.ok) {
          const activeRow = JSON.parse(actRes.response.body) as ODataRow;
          recordEtags([activeRow], actRes.response.headers);
          setOpenRow(activeRow);
          populateFormFromRow(activeRow);
          setEditMode(false);
          await loadList();
          setToastMessage('Draft activated & saved!');
        } else if (actRes) {
          handleHttpFailure(actRes, openRow);
        }
      } else {
        const isNew =
          isCreatingNew || allFields.filter((f) => f.isKey).every((kf) => !getRowValue(openRow, kf));
        const payload = buildWritablePayload(isNew);
        const res = isNew
          ? await callOdata('POST', `${activeService.basePath}/${activeEntity.alias}`, payload)
          : await callOdata(
              'PATCH',
              `${activeService.basePath}/${activeEntity.alias}${buildKeyPredicate(activeEntity, openRow)}`,
              payload,
              undefined,
              etagHeadersFor(openRow)
            );
        if (res?.ok) {
          const saved = JSON.parse(res.response.body) as ODataRow;
          recordEtags([saved], res.response.headers);
          setOpenRow(saved);
          setIsCreatingNew(false);
          setDeepInsertChildren({});
          populateFormFromRow(saved);
          setEditMode(false);
          await loadList();
          setToastMessage(isNew ? 'Entity created!' : 'Changes saved!');
        } else if (res) {
          handleHttpFailure(res, openRow);
        }
      }
    } finally {
      setLoading(false);
    }
  };

  const handleDiscardDraft = async () => {
    if (!activeService || !activeEntity || !openRow) return;
    setLoading(true);
    setValidationErrors([]);
    setConcurrencyConflict(null);
    try {
      const pred = buildKeyPredicate(activeEntity, openRow);
      await callOdata(
        'POST',
        `${activeService.basePath}/${activeEntity.alias}${pred}/draftDiscard`,
        {},
        undefined,
        etagHeadersFor(openRow)
      );
      await loadList();
      setOpenRow(null);
      setEditMode(false);
      setToastMessage('Draft discarded.');
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteRow = async (targetRow: ODataRow) => {
    if (!activeService || !activeEntity) return;
    setLoading(true);
    setConcurrencyConflict(null);
    try {
      const pred = buildKeyPredicate(activeEntity, targetRow);
      const res = await callOdata(
        'DELETE',
        `${activeService.basePath}/${activeEntity.alias}${pred}`,
        undefined,
        undefined,
        etagHeadersFor(targetRow)
      );
      if (res?.ok) {
        if (openRow && rowUid(activeEntity, openRow) === rowUid(activeEntity, targetRow)) {
          setOpenRow(null);
          setEditMode(false);
        }
        setSelectedUid(null);
        await loadList();
        setToastMessage('Entity deleted.');
      } else if (res) {
        handleHttpFailure(res, targetRow);
      }
    } finally {
      setLoading(false);
    }
  };

  const executeBoundActionNow = async (
    actionName: string,
    targetRow: ODataRow,
    paramsBody: Record<string, unknown> = {}
  ) => {
    if (!activeService || !activeEntity) return;
    setLoading(true);
    setValidationErrors([]);
    setConcurrencyConflict(null);
    setBannerInfo(null);
    try {
      const pred = buildKeyPredicate(activeEntity, targetRow);
      const res = await callOdata(
        'POST',
        `${activeService.basePath}/${activeEntity.alias}${pred}/${actionName}`,
        paramsBody,
        undefined,
        etagHeadersFor(targetRow)
      );
      if (res?.ok) {
        const resultRow = JSON.parse(res.response.body) as ODataRow;
        recordEtags([resultRow], res.response.headers);
        await loadList();
        if (openRow) {
          setOpenRow(resultRow);
          populateFormFromRow(resultRow);
          setEditMode(resultRow.IsActiveEntity === false);
        }
        setToastMessage(`Executed action ${actionName}.`);
      } else if (res) {
        handleHttpFailure(res, targetRow);
      }
    } finally {
      setLoading(false);
    }
  };

  const executeStaticActionNow = async (
    actionName: string,
    paramsBody: Record<string, unknown> = {}
  ) => {
    if (!activeService || !activeEntity) return;
    setLoading(true);
    setValidationErrors([]);
    setBannerInfo(null);
    try {
      const qualified = csdlMeta?.namespace
        ? `${csdlMeta.namespace}.${actionName}`
        : actionName;
      const res = await callOdata(
        'POST',
        `${activeService.basePath}/${activeEntity.alias}/${qualified}`,
        paramsBody
      );
      if (res?.ok) {
        await loadList();
        setBannerInfo(`Static action ${actionName} succeeded: ${res.response.body || 'OK'}`);
        setToastMessage(`Executed static action ${actionName}.`);
      } else if (res) {
        handleHttpFailure(res, null);
      }
    } finally {
      setLoading(false);
    }
  };

  const executeRapFunctionNow = async (
    op: CsdlOperation,
    paramValues: Record<string, string>,
    targetRow?: ODataRow
  ) => {
    if (!activeService || !activeEntity) return;
    setLoading(true);
    setValidationErrors([]);
    setBannerInfo(null);
    try {
      const qualified = csdlMeta?.namespace ? `${csdlMeta.namespace}.${op.name}` : op.name;
      const argStr = formatODataFunctionParams(op.parameters, paramValues);
      let path: string;
      if (!op.isBound) {
        path = `${activeService.basePath}/${op.name}${argStr}`;
      } else if (op.isCollectionBound) {
        path = `${activeService.basePath}/${activeEntity.alias}/${qualified}${argStr}`;
      } else {
        const row = targetRow || openRow || selectedRow;
        if (!row) return;
        const pred = buildKeyPredicate(activeEntity, row);
        path = `${activeService.basePath}/${activeEntity.alias}${pred}/${qualified}${argStr}`;
      }
      const res = await callOdata('GET', path);
      if (res?.ok) {
        setBannerInfo(`Function ${op.name}${argStr} → ${res.response.body}`);
        setToastMessage(`Executed RAP function ${op.name}.`);
      } else if (res) {
        handleHttpFailure(res, targetRow ?? null);
      }
    } finally {
      setLoading(false);
    }
  };

  const triggerAction = (actAnnot: UiActionAnnotation, targetRow: ODataRow) => {
    const def: ServiceActionInfo | undefined = activeEntity?.actionDefs?.find(
      (a) => a.name.toUpperCase() === actAnnot.dataAction.toUpperCase()
    );
    if (def && def.params && def.params.length > 0) {
      const initParams: Record<string, string> = {};
      for (const p of def.params) {
        initParams[p.jsonName] = '';
      }
      setActionParamValues(initParams);
      setPendingAction({
        kind: 'bound-action',
        name: def.name,
        label: actAnnot.label,
        params: def.params.map((p) => ({
          name: p.jsonName,
          displayName: p.displayName,
          edmType: p.edmType,
        })),
        targetRow,
      });
      return;
    }
    void executeBoundActionNow(actAnnot.dataAction, targetRow, {});
  };

  const triggerStaticAction = (op: CsdlOperation) => {
    if (op.parameters.length > 0) {
      const init: Record<string, string> = {};
      for (const p of op.parameters) init[p.name] = '';
      setActionParamValues(init);
      setPendingAction({
        kind: 'static-action',
        name: op.name,
        label: humanizeFieldName(op.name),
        params: op.parameters.map((p) => ({
          name: p.name,
          displayName: p.name,
          edmType: p.type,
        })),
      });
      return;
    }
    void executeStaticActionNow(op.name, {});
  };

  const triggerRapFunction = (op: CsdlOperation, targetRow?: ODataRow) => {
    if (op.parameters.length > 0) {
      const init: Record<string, string> = {};
      for (const p of op.parameters) init[p.name] = '';
      setActionParamValues(init);
      setPendingAction({
        kind: op.isCollectionBound || !op.isBound ? 'static-function' : 'bound-function',
        name: op.name,
        label: `Function: ${humanizeFieldName(op.name)}`,
        params: op.parameters.map((p) => ({
          name: p.name,
          displayName: p.name,
          edmType: p.type,
        })),
        targetRow,
      });
      return;
    }
    void executeRapFunctionNow(op, {}, targetRow);
  };

  const openValueHelp = async (field: ServiceFieldInfo, def: ValueHelpDef) => {
    const { data } = await wasmClient.preview(files, def.entityName, 50);
    if (data.ok && data.preview) {
      setVhModal({
        field,
        def,
        columns: data.preview.columns.map(([c]) => c),
        rows: data.preview.rows,
        filter: '',
      });
    } else {
      setToastMessage(`Value Help ${def.entityName}: ${data.error || 'No rows available'}`);
    }
  };

  const handleAttachmentUpload = (
    field: ServiceFieldInfo,
    lo: { mimeType?: string; fileName?: string; acceptableMimeTypes?: string[] },
    file: File
  ) => {
    if (
      lo.acceptableMimeTypes &&
      lo.acceptableMimeTypes.length > 0 &&
      file.type &&
      !lo.acceptableMimeTypes.some((m) => m.toLowerCase() === file.type.toLowerCase())
    ) {
      setToastMessage(
        `Unsupported MIME type "${file.type}". Allowed: ${lo.acceptableMimeTypes.join(', ')}`
      );
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      setFormDraft((prev) => {
        const next = { ...prev, [field.jsonName]: dataUrl };
        if (lo.mimeType) {
          const mf = allFields.find((f) => normId(f.name) === normId(lo.mimeType!));
          if (mf) next[mf.jsonName] = file.type || 'image/png';
        }
        if (lo.fileName) {
          const ff = allFields.find((f) => normId(f.name) === normId(lo.fileName!));
          if (ff) next[ff.jsonName] = file.name;
        }
        return next;
      });
    };
    reader.readAsDataURL(file);
  };

  const selectedRow = useMemo(() => {
    if (!activeEntity || !selectedUid) return null;
    return rows.find((r) => rowUid(activeEntity, r) === selectedUid) || null;
  }, [activeEntity, rows, selectedUid]);

  const fieldErrorMessage = (field: ServiceFieldInfo): string | null => {
    const match = validationErrors.find(
      (d) =>
        d.target &&
        (normId(d.target) === normId(field.name) ||
          d.target.toLowerCase() === field.jsonName.toLowerCase())
    );
    return match ? match.message : null;
  };

  if (publishedProgramId === null || !activeService || !activeEntity) {
    return (
      <div className="fiori-empty-state" data-testid="fiori-preview-empty">
        <MessageStrip design="Information" hideCloseButton>
          Publish an OData V4 CDS Service Definition (<code>SRVD</code>) to launch the interactive
          SAP Fiori Elements Preview (List Report &amp; Object Page).
        </MessageStrip>
        <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
          <Button design="Emphasized" onClick={() => void publishServices()}>
            Publish Current Workspace
          </Button>
          <Button
            design="Default"
            onClick={() => void loadStarter('rap100-travel-app')}
            data-testid="btn-load-rap100-starter"
          >
            Load RAP100 Travel App (Full Workshop Solution)
          </Button>
        </div>
      </div>
    );
  }

  const headerInfo = activeEntity.uiMetadata?.headerInfo;
  const listTitle =
    headerInfo?.typeNamePlural || activeEntity.uiMetadata?.label || activeEntity.alias;
  const objectTypeName = headerInfo?.typeName || activeEntity.alias;

  const renderCellDisplay = (row: ODataRow, field: ServiceFieldInfo, ui?: UiFieldAnnotation) => {
    const raw = String(getRowValue(row, field) ?? '');
    const textVal = ui?.textElement ? getRowValueByName(row, ui.textElement) : '';
    const currencyVal = ui?.currencyCodeField ? getRowValueByName(row, ui.currencyCodeField) : '';
    const uomVal = ui?.unitOfMeasureField ? getRowValueByName(row, ui.unitOfMeasureField) : '';

    if (field.name.includes('STATUS')) {
      const label =
        ui?.textArrangement === 'TEXT_ONLY' && textVal
          ? textVal
          : textVal
          ? `${textVal} (${raw})`
          : raw;
      return (
        <Tag design={statusTagDesign(raw || textVal)} hideStateIcon>
          {label || '—'}
        </Tag>
      );
    }
    if (currencyVal && raw) {
      return (
        <span style={{ fontVariantNumeric: 'tabular-nums' }}>
          {raw} <b>{currencyVal}</b>
        </span>
      );
    }
    if (uomVal && raw) {
      return (
        <span style={{ fontVariantNumeric: 'tabular-nums' }} data-testid={`fiori-qty-${field.jsonName}`}>
          {raw} <b>{uomVal}</b>
        </span>
      );
    }
    if (textVal) {
      if (ui?.textArrangement === 'TEXT_ONLY') return textVal;
      return (
        <span>
          {textVal}{' '}
          <span style={{ color: 'var(--ide-muted)', fontSize: 11.5 }}>({raw})</span>
        </span>
      );
    }
    return raw || '—';
  };

  const highestSapSeverity: 1 | 2 | 3 | 4 = sapMessages.reduce<1 | 2 | 3 | 4>(
    (acc, m) => (m.numericSeverity > acc ? m.numericSeverity : acc),
    1
  );

  return (
    <div
      className={`fiori-preview-shell ${fullscreen ? 'fiori-fullscreen' : ''}`}
      data-testid="fiori-preview-shell"
    >
      {/* Fiori Preview Chrome Bar */}
      <div className="fiori-chrome-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 700, fontSize: 13 }}>SAP Fiori Preview</span>
          <Tag design="Positive" hideStateIcon>
            {activeService.displayName}
          </Tag>
          {activeService.entities.length > 1 && (
            <Select
              accessibleName="Fiori Entity Set"
              onChange={(e) => {
                const alias = e.detail.selectedOption?.getAttribute('data-alias');
                if (alias) {
                  setOpenRow(null);
                  setEditMode(false);
                  void openFioriPreview(activeService.name, alias);
                }
              }}
            >
              {activeService.entities.map((e) => (
                <Option key={e.alias} data-alias={e.alias} selected={e.alias === activeEntity.alias}>
                  {e.alias}
                </Option>
              ))}
            </Select>
          )}
          {activeEntity.withDraft && (
            <Tag design="Information" hideStateIcon>
              Draft-Enabled
            </Tag>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {sapMessages.length > 0 && (
            <Button
              design="Transparent"
              onClick={() => setSapMessagesExpanded((v) => !v)}
              data-testid="fiori-sap-messages-toggle"
            >
              Messages ({sapMessages.length})
            </Button>
          )}
          <Button
            design="Transparent"
            icon="refresh"
            disabled={loading}
            onClick={() => void loadList()}
            tooltip="Refresh OData Entity Set"
          />
          <Button
            design="Transparent"
            onClick={() => setActiveOutputTab('services')}
            tooltip="Inspect raw OData V4 Service Binding & HTTP Tester"
          >
            OData Tester
          </Button>
          <Button
            design="Transparent"
            icon={fullscreen ? 'exit-full-screen' : 'full-screen'}
            onClick={() => setFullscreen(!fullscreen)}
            tooltip={fullscreen ? 'Exit Fullscreen Preview' : 'Expand Fiori Preview Fullscreen'}
            data-testid="btn-fiori-fullscreen"
          />
        </div>
      </div>

      {/* `sap-messages` Horizon Banner & Expandable Popover */}
      {sapMessages.length > 0 && (
        <div className="fiori-sap-messages-box" data-testid="fiori-sap-messages">
          <MessageStrip
            design={severityDesign(highestSapSeverity)}
            onClose={() => {
              setSapMessages([]);
              setSapMessagesExpanded(false);
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span>
                <b>sap-messages ({sapMessages.length}):</b> {sapMessages[0].message}
                {sapMessages.length > 1 ? ` (+${sapMessages.length - 1} more)` : ''}
              </span>
              {sapMessages.length > 1 && (
                <button
                  type="button"
                  className="services-subtab-btn"
                  onClick={() => setSapMessagesExpanded((v) => !v)}
                >
                  {sapMessagesExpanded ? 'Hide' : 'Details'}
                </button>
              )}
            </div>
          </MessageStrip>
          {sapMessagesExpanded && (
            <div className="fiori-sap-messages-popover">
              {sapMessages.map((msg, idx) => (
                <div key={idx} className="fiori-sap-message-item">
                  <Tag design={severityDesign(msg.numericSeverity)} hideStateIcon>
                    {severityLabel(msg.numericSeverity)}
                  </Tag>
                  <div>
                    <div style={{ fontSize: 12.5 }}>{msg.message}</div>
                    {(msg.code || msg.target) && (
                      <div style={{ fontSize: 11, color: 'var(--ide-muted)' }}>
                        {msg.code ? `[${msg.code}] ` : ''}
                        {msg.target ? `Target: ${msg.target}` : ''}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 412 Concurrency Conflict Banner (ETag / If-Match) */}
      {concurrencyConflict && (
        <div data-testid="fiori-412-banner">
          <MessageStrip design="Critical" hideCloseButton>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <span>
                <b>412 Concurrency Conflict:</b> {concurrencyConflict.message}
              </span>
              <Button
                design="Emphasized"
                icon="refresh"
                onClick={() => void handleReloadConflictEntity()}
                data-testid="fiori-btn-reload-412"
              >
                Reload Entity
              </Button>
            </div>
          </MessageStrip>
        </div>
      )}

      {/* ─── VIEW 1: FIORI LIST REPORT ─────────────────────────────────────── */}
      {!openRow && (
        <div className="fiori-list-report" data-testid="fiori-list-report">
          {/* Filter Bar with real OData V4 `$search` */}
          <div className="fiori-filter-bar">
            <div className="fiori-filter-item">
              <label>Search ($search)</label>
              <Input
                placeholder={
                  activeEntity.uiMetadata?.searchable
                    ? 'OData $search (e.g. Berlin OR EUR)…'
                    : 'Free-text $search…'
                }
                value={searchText}
                onInput={(e) => setSearchText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void loadList();
                }}
                data-testid="fiori-search-input"
              />
            </div>
            {activeEntity.withDraft && (
              <div className="fiori-filter-item">
                <label>Editing Status</label>
                <Select
                  onChange={(e) => {
                    const v = (e.detail.selectedOption?.getAttribute('data-st') || 'all') as
                      | 'all'
                      | 'draft'
                      | 'active';
                    setEditingStatusFilter(v);
                  }}
                >
                  <Option data-st="all" selected={editingStatusFilter === 'all'}>
                    All
                  </Option>
                  <Option data-st="draft" selected={editingStatusFilter === 'draft'}>
                    Own Draft
                  </Option>
                  <Option data-st="active" selected={editingStatusFilter === 'active'}>
                    Unchanged (Active)
                  </Option>
                </Select>
              </div>
            )}
            {selectionFields.map(({ field, ui }) => (
              <div key={field.name} className="fiori-filter-item">
                <label>{ui?.label || humanizeFieldName(field.displayName)}</label>
                <Input
                  value={filterValues[field.jsonName] || ''}
                  onInput={(e) =>
                    setFilterValues((prev) => ({ ...prev, [field.jsonName]: e.target.value }))
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void loadList();
                  }}
                />
              </div>
            ))}
            <div className="fiori-filter-actions">
              <Button
                design="Emphasized"
                icon="search"
                disabled={loading}
                onClick={() => void loadList()}
                data-testid="fiori-btn-go"
              >
                Go
              </Button>
              <Button
                design="Transparent"
                onClick={() => {
                  setSearchText('');
                  setFilterValues({});
                  setEditingStatusFilter('all');
                }}
              >
                Clear
              </Button>
            </div>
          </div>

          {validationErrors.length > 0 && (
            <div style={{ marginBottom: 10 }}>
              <MessageStrip design="Negative" onClose={() => setValidationErrors([])}>
                {validationErrors.map((d) => d.message).join(' · ')}
              </MessageStrip>
            </div>
          )}

          {bannerInfo && (
            <div style={{ marginBottom: 10 }} data-testid="fiori-list-banner">
              <MessageStrip design="Positive" onClose={() => setBannerInfo(null)}>
                {bannerInfo}
              </MessageStrip>
            </div>
          )}

          {/* List Report Toolbar (including Static Actions, RAP Functions & Resume Draft) */}
          <div className="fiori-table-toolbar">
            <div style={{ fontWeight: 700, fontSize: 14 }}>
              {listTitle} ({rows.length})
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {staticActions.map((sa) => (
                <Button
                  key={`sa-${sa.name}`}
                  design="Default"
                  disabled={loading}
                  onClick={() => triggerStaticAction(sa)}
                  tooltip={`Static/Collection Action: POST /${activeEntity.alias}/${sa.name}`}
                  data-testid={`fiori-static-action-${sa.name}`}
                >
                  ⚡ {humanizeFieldName(sa.name)}
                </Button>
              ))}
              {rapFunctions.map((fn) => {
                const needsRow = fn.isBound && !fn.isCollectionBound;
                return (
                  <Button
                    key={`fn-${fn.name}`}
                    design="Transparent"
                    disabled={loading || (needsRow && !selectedRow)}
                    onClick={() => triggerRapFunction(fn, selectedRow ?? undefined)}
                    tooltip={`RAP Function: GET ${fn.name}()`}
                    data-testid={`fiori-rap-func-${fn.name}`}
                  >
                    ƒ {humanizeFieldName(fn.name)}
                  </Button>
                );
              })}
              {listActions.map((act) => (
                <Button
                  key={act.dataAction}
                  design="Default"
                  disabled={
                    loading || !selectedRow || !isActionEnabled(selectedRow, act.dataAction)
                  }
                  onClick={() => selectedRow && triggerAction(act, selectedRow)}
                  data-testid={`fiori-list-action-${act.dataAction}`}
                >
                  {act.label}
                </Button>
              ))}
              {activeEntity.withDraft &&
                selectedRow &&
                (selectedRow.IsActiveEntity === false || selectedRow.HasDraftEntity) && (
                  <Button
                    design="Default"
                    disabled={loading}
                    onClick={() => void handleResumeDraft(selectedRow)}
                    data-testid="fiori-list-btn-resume"
                  >
                    Resume Draft
                  </Button>
                )}
              {activeEntity.hasCreate && (
                <Button
                  design="Emphasized"
                  icon="add"
                  disabled={loading}
                  onClick={() => void handleCreate()}
                  data-testid="fiori-btn-create"
                >
                  {childCompositions.length > 0 ? 'Create (+ Deep Insert)' : 'Create'}
                </Button>
              )}
              {activeEntity.hasDelete && (
                <Button
                  design="Transparent"
                  icon="delete"
                  disabled={
                    loading ||
                    !selectedRow ||
                    selectedRow['@sap.features']?.delete === false
                  }
                  onClick={() => selectedRow && void handleDeleteRow(selectedRow)}
                  data-testid="fiori-btn-delete"
                >
                  Delete
                </Button>
              )}
            </div>
          </div>

          {/* List Report Data Table */}
          <div style={{ overflowX: 'auto' }}>
            <table className="horizon-data-table fiori-lr-table" data-testid="fiori-lr-table">
              <thead>
                <tr>
                  <th style={{ width: 32 }} />
                  {lineItemColumns.map(({ field, ui }) => (
                    <th key={field.name}>{ui?.label || humanizeFieldName(field.displayName)}</th>
                  ))}
                  {activeEntity.withDraft && <th>State</th>}
                  <th style={{ width: 64 }} />
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td
                      colSpan={lineItemColumns.length + (activeEntity.withDraft ? 3 : 2)}
                      style={{ textAlign: 'center', color: 'var(--ide-muted)', padding: 18 }}
                    >
                      No {listTitle.toLowerCase()} found. Press <b>Run (F9)</b> if your workspace has
                      a data generator, or click <b>Create</b>.
                    </td>
                  </tr>
                ) : (
                  rows.map((row) => {
                    const uid = rowUid(activeEntity, row);
                    const isSelected = uid === selectedUid;
                    return (
                      <tr
                        key={uid}
                        className={isSelected ? 'fiori-row-selected' : ''}
                        onClick={() => setSelectedUid(uid)}
                        onDoubleClick={() => openObjectPage(row)}
                        data-testid={`fiori-row-${uid}`}
                      >
                        <td onClick={(e) => e.stopPropagation()}>
                          <input
                            type="radio"
                            name="fiori-lr-sel"
                            checked={isSelected}
                            onChange={() => setSelectedUid(uid)}
                            aria-label={`Select row ${uid}`}
                          />
                        </td>
                        {lineItemColumns.map(({ field, ui }) => (
                          <td key={field.name}>{renderCellDisplay(row, field, ui)}</td>
                        ))}
                        {activeEntity.withDraft && (
                          <td>
                            {row.IsActiveEntity === false ? (
                              <Tag design="Critical" hideStateIcon>
                                Draft
                              </Tag>
                            ) : row.HasDraftEntity ? (
                              <Tag design="Information" hideStateIcon>
                                Active (Draft exists)
                              </Tag>
                            ) : (
                              <Tag design="Neutral" hideStateIcon>
                                Active
                              </Tag>
                            )}
                          </td>
                        )}
                        <td>
                          <Button
                            design="Transparent"
                            onClick={(e) => {
                              e.stopPropagation();
                              openObjectPage(row);
                            }}
                            data-testid={`fiori-open-${uid}`}
                          >
                            Open →
                          </Button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ─── VIEW 2: FIORI OBJECT PAGE ─────────────────────────────────────── */}
      {openRow && (
        <div className="fiori-object-page" data-testid="fiori-object-page">
          {/* Object Page Header */}
          <div className="fiori-op-header">
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <Button
                design="Transparent"
                icon="nav-back"
                onClick={() => {
                  setOpenRow(null);
                  setIsCreatingNew(false);
                  setEditMode(false);
                  setValidationErrors([]);
                  setConcurrencyConflict(null);
                  void loadList();
                }}
                data-testid="fiori-op-back"
              >
                {listTitle}
              </Button>
              {headerInfo?.imageUrl &&
                formDraft[
                  allFields.find((f) => normId(f.name) === normId(headerInfo.imageUrl!))?.jsonName ??
                    ''
                ]?.startsWith('data:image') && (
                  <img
                    src={
                      formDraft[
                        allFields.find((f) => normId(f.name) === normId(headerInfo.imageUrl!))!
                          .jsonName
                      ]
                    }
                    alt={objectTypeName}
                    className="fiori-op-avatar"
                  />
                )}
              <div>
                <div style={{ fontWeight: 700, fontSize: 16 }}>
                  {isCreatingNew ? `New ${objectTypeName}` : objectTypeName}{' '}
                  {!isCreatingNew && headerInfo?.descriptionValue
                    ? getRowValueByName(openRow, headerInfo.descriptionValue)
                    : ''}
                </div>
                <div style={{ display: 'flex', gap: 6, marginTop: 3, alignItems: 'center', flexWrap: 'wrap' }}>
                  {isCreatingNew ? (
                    <Tag design="Information" hideStateIcon>
                      New Entity
                    </Tag>
                  ) : openRow.IsActiveEntity === false ? (
                    <Tag design="Critical" hideStateIcon>
                      Draft (Unsaved)
                    </Tag>
                  ) : (
                    <Tag design="Positive" hideStateIcon>
                      Active
                    </Tag>
                  )}
                  {editMode && (
                    <Tag design="Information" hideStateIcon>
                      Edit Mode
                    </Tag>
                  )}
                  {!isCreatingNew && (extractODataEtag(openRow) || entityEtags[rowUid(activeEntity, openRow)]) && (
                    <Tag design="Neutral" hideStateIcon>
                      ETag tracked
                    </Tag>
                  )}
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {!editMode &&
                rapFunctions
                  .filter((fn) => fn.isBound && !fn.isCollectionBound)
                  .map((fn) => (
                    <Button
                      key={`op-fn-${fn.name}`}
                      design="Transparent"
                      disabled={loading}
                      onClick={() => triggerRapFunction(fn, openRow)}
                      data-testid={`fiori-op-func-${fn.name}`}
                    >
                      ƒ {humanizeFieldName(fn.name)}
                    </Button>
                  ))}
              {!editMode &&
                objectPageActions.map((act) => (
                  <Button
                    key={act.dataAction}
                    design="Default"
                    disabled={loading || !isActionEnabled(openRow, act.dataAction)}
                    onClick={() => triggerAction(act, openRow)}
                    data-testid={`fiori-op-action-${act.dataAction}`}
                  >
                    {act.label}
                  </Button>
                ))}
              {!isCreatingNew &&
                activeEntity.withDraft &&
                (openRow.IsActiveEntity === false || openRow.HasDraftEntity) && (
                  <Button
                    design="Default"
                    disabled={loading}
                    onClick={() => void handleResumeDraft(openRow)}
                    data-testid="fiori-op-btn-resume"
                  >
                    Resume Draft
                  </Button>
                )}
              {!editMode && activeEntity.hasUpdate && (
                <Button
                  design="Emphasized"
                  icon="edit"
                  disabled={
                    loading ||
                    openRow['@sap.features']?.update === false ||
                    (activeEntity.withDraft && !isActionEnabled(openRow, 'Edit'))
                  }
                  onClick={() => void handleEdit()}
                  data-testid="fiori-op-btn-edit"
                >
                  Edit
                </Button>
              )}
              {!editMode && activeEntity.hasDelete && (
                <Button
                  design="Transparent"
                  icon="delete"
                  disabled={loading || openRow['@sap.features']?.delete === false}
                  onClick={() => void handleDeleteRow(openRow)}
                  data-testid="fiori-op-btn-delete"
                >
                  Delete
                </Button>
              )}
            </div>
          </div>

          {/* Validation / Info Banners */}
          {validationErrors.length > 0 && (
            <div style={{ marginBottom: 10 }} data-testid="fiori-validation-messages">
              <MessageStrip design="Negative" hideCloseButton>
                <div>
                  <b>Validation Messages ({validationErrors.length}):</b>
                  <ul style={{ margin: '4px 0 0 18px', padding: 0 }}>
                    {validationErrors.map((d, i) => (
                      <li key={i}>
                        {d.target ? <b>{d.target}: </b> : null}
                        {d.message}
                      </li>
                    ))}
                  </ul>
                </div>
              </MessageStrip>
            </div>
          )}
          {bannerInfo && (
            <div style={{ marginBottom: 10 }}>
              <MessageStrip design="Positive" onClose={() => setBannerInfo(null)}>
                {bannerInfo}
              </MessageStrip>
            </div>
          )}

          {/* Object Page Section / Identification Form */}
          <div className="fiori-op-section">
            <div className="fiori-op-section-title">
              {activeEntity.uiMetadata?.facets?.[0]?.label || `${objectTypeName} Details`}
            </div>
            <div className="fiori-op-form-grid">
              {identificationFields.map(({ field, ui }) => {
                const label = ui?.label || humanizeFieldName(field.displayName);
                const val = formDraft[field.jsonName] ?? '';
                const readOnly =
                  !editMode || field.isReadonly || (field.isKey && !isCreatingNew);
                const errMsg = fieldErrorMessage(field);
                const textVal = ui?.textElement ? getRowValueByName(openRow, ui.textElement) : '';
                const currVal = ui?.currencyCodeField
                  ? formDraft[
                      allFields.find((f) => normId(f.name) === normId(ui.currencyCodeField!))
                        ?.jsonName ?? ''
                    ] || getRowValueByName(openRow, ui.currencyCodeField)
                  : '';
                const uomVal = ui?.unitOfMeasureField
                  ? formDraft[
                      allFields.find((f) => normId(f.name) === normId(ui.unitOfMeasureField!))
                        ?.jsonName ?? ''
                    ] || getRowValueByName(openRow, ui.unitOfMeasureField)
                  : '';

                // Attachment Stream (`@Semantics.largeObject`)
                if (ui?.largeObject) {
                  const fileNameField = ui.largeObject.fileName
                    ? allFields.find(
                        (f) => normId(f.name) === normId(ui.largeObject!.fileName!)
                      )
                    : undefined;
                  const attachedFileName =
                    (fileNameField ? formDraft[fileNameField.jsonName] : '') ||
                    (ui.largeObject.fileName
                      ? getRowValueByName(openRow, ui.largeObject.fileName)
                      : '') ||
                    'attachment';
                  return (
                    <div key={field.name} className="fiori-form-field">
                      <label>{label}</label>
                      {val.startsWith('data:image') && (
                        <img
                          src={val}
                          alt={attachedFileName || label}
                          style={{
                            maxWidth: 160,
                            maxHeight: 110,
                            borderRadius: 6,
                            border: '1px solid var(--ide-border)',
                            marginBottom: 6,
                          }}
                        />
                      )}
                      {val && (
                        <div style={{ marginBottom: 6 }}>
                          <a
                            href={val}
                            download={attachedFileName}
                            data-testid="fiori-attachment-download"
                            style={{ fontSize: 12, color: 'var(--ide-brand)', fontWeight: 600 }}
                          >
                            Download {attachedFileName}
                          </a>
                        </div>
                      )}
                      {editMode ? (
                        <label className="fiori-upload-label">
                          <input
                            type="file"
                            accept={ui.largeObject.acceptableMimeTypes?.join(',') || 'image/*'}
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file) handleAttachmentUpload(field, ui.largeObject!, file);
                            }}
                          />
                          <span>Upload {label} (PNG/JPEG)</span>
                        </label>
                      ) : (
                        !val && <div className="fiori-readonly-val">No attachment</div>
                      )}
                    </div>
                  );
                }

                return (
                  <div key={field.name} className="fiori-form-field">
                    <label>
                      {label}
                      {field.isMandatory && <span style={{ color: '#dc2626' }}> *</span>}
                    </label>
                    {readOnly ? (
                      <div className="fiori-readonly-val">
                        {renderCellDisplay(openRow, field, ui)}
                      </div>
                    ) : (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <Input
                          type={
                            field.edmType === 'Edm.Date'
                              ? 'Text'
                              : field.edmType === 'Edm.Decimal' ||
                                field.edmType === 'Edm.Int32' ||
                                field.edmType === 'Edm.Int64'
                              ? 'Number'
                              : 'Text'
                          }
                          value={val}
                          valueState={errMsg ? 'Negative' : 'None'}
                          placeholder={field.edmType === 'Edm.Date' ? 'YYYY-MM-DD' : undefined}
                          onInput={(e) =>
                            setFormDraft((prev) => ({ ...prev, [field.jsonName]: e.target.value }))
                          }
                          style={{ flex: 1 }}
                          data-testid={`fiori-field-${field.jsonName}`}
                        />
                        {(currVal || uomVal) && (
                          <span style={{ fontWeight: 600, fontSize: 12, color: 'var(--ide-muted)' }}>
                            {currVal || uomVal}
                          </span>
                        )}
                        {ui?.valueHelp && (
                          <Button
                            design="Transparent"
                            icon="value-help"
                            tooltip={`Value Help: ${ui.valueHelp.entityName}`}
                            onClick={() => void openValueHelp(field, ui.valueHelp!)}
                            data-testid={`fiori-vh-${field.jsonName}`}
                          />
                        )}
                      </div>
                    )}
                    {!readOnly && textVal && (
                      <div style={{ fontSize: 11, color: 'var(--ide-muted)', marginTop: 2 }}>
                        {textVal}
                      </div>
                    )}
                    {errMsg && (
                      <div style={{ fontSize: 11.5, color: '#dc2626', marginTop: 2 }}>{errMsg}</div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Deep Insert Inline Child Composition Rows (on Create!) */}
          {isCreatingNew && childCompositions.length > 0 && (
            <div className="fiori-op-section" data-testid="fiori-deep-insert-section">
              {childCompositions.map(({ nav, childProps }) => {
                const cRows = deepInsertChildren[nav.name] ?? [];
                return (
                  <div key={nav.name} style={{ marginBottom: 12 }}>
                    <div
                      className="fiori-op-section-title"
                      style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                    >
                      <span>
                        Deep Insert Child Composition: <code>{nav.name}</code> ({cRows.length})
                      </span>
                      <Button
                        design="Default"
                        icon="add"
                        onClick={() => {
                          const empty: Record<string, string> = {};
                          for (const cp of childProps) empty[cp.name] = '';
                          setDeepInsertChildren((prev) => ({
                            ...prev,
                            [nav.name]: [...(prev[nav.name] ?? []), empty],
                          }));
                        }}
                        data-testid={`fiori-add-child-${nav.name}`}
                      >
                        Add {nav.name} Row
                      </Button>
                    </div>
                    {cRows.length === 0 ? (
                      <div style={{ fontSize: 12, color: 'var(--ide-muted)' }}>
                        Click <b>Add {nav.name} Row</b> to include inline child rows in{' '}
                        <code>POST /{activeEntity.alias}</code> (OData V4 Deep Insert).
                      </div>
                    ) : (
                      <div style={{ overflowX: 'auto' }}>
                        <table className="horizon-data-table" style={{ marginBottom: 0 }}>
                          <thead>
                            <tr>
                              {childProps.map((cp) => (
                                <th key={cp.name}>{humanizeFieldName(cp.name)}</th>
                              ))}
                              <th style={{ width: 52 }} />
                            </tr>
                          </thead>
                          <tbody>
                            {cRows.map((cr, rIdx) => (
                              <tr key={rIdx}>
                                {childProps.map((cp) => (
                                  <td key={cp.name}>
                                    <Input
                                      value={cr[cp.name] ?? ''}
                                      type={
                                        cp.type === 'Edm.Int32' ||
                                        cp.type === 'Edm.Int64' ||
                                        cp.type === 'Edm.Decimal'
                                          ? 'Number'
                                          : 'Text'
                                      }
                                      onInput={(e) => {
                                        const v = e.target.value;
                                        setDeepInsertChildren((prev) => ({
                                          ...prev,
                                          [nav.name]: (prev[nav.name] ?? []).map((rowItem, i) =>
                                            i === rIdx ? { ...rowItem, [cp.name]: v } : rowItem
                                          ),
                                        }));
                                      }}
                                      style={{ width: '100%', minWidth: 90 }}
                                    />
                                  </td>
                                ))}
                                <td>
                                  <Button
                                    design="Transparent"
                                    icon="delete"
                                    onClick={() =>
                                      setDeepInsertChildren((prev) => ({
                                        ...prev,
                                        [nav.name]: (prev[nav.name] ?? []).filter(
                                          (_, i) => i !== rIdx
                                        ),
                                      }))
                                    }
                                  />
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Sticky Draft / Save Footer */}
          {editMode && (
            <div className="fiori-op-footer" data-testid="fiori-op-footer">
              <div>
                {validationErrors.length > 0 && (
                  <Tag design="Negative" hideStateIcon>
                    {validationErrors.length} error{validationErrors.length === 1 ? '' : 's'}
                  </Tag>
                )}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {!isCreatingNew && activeEntity.withDraft && openRow.IsActiveEntity === false && (
                  <>
                    <Button
                      design="Default"
                      disabled={loading}
                      onClick={() => void handleResumeDraft(openRow)}
                      data-testid="fiori-op-footer-resume"
                    >
                      Resume Draft
                    </Button>
                    <Button
                      design="Default"
                      disabled={loading}
                      onClick={() => void handlePrepareDraft()}
                      data-testid="fiori-op-btn-prepare"
                    >
                      Validate (Prepare)
                    </Button>
                  </>
                )}
                <Button
                  design="Emphasized"
                  disabled={loading}
                  onClick={() => void handleSave()}
                  data-testid="fiori-op-btn-save"
                >
                  {isCreatingNew ? 'Create' : 'Save'}
                </Button>
                {!isCreatingNew && activeEntity.withDraft && openRow.IsActiveEntity === false ? (
                  <Button
                    design="Transparent"
                    disabled={loading}
                    onClick={() => void handleDiscardDraft()}
                    data-testid="fiori-op-btn-discard"
                  >
                    Discard Draft
                  </Button>
                ) : (
                  <Button
                    design="Transparent"
                    onClick={() => {
                      if (isCreatingNew) {
                        setOpenRow(null);
                        setIsCreatingNew(false);
                      }
                      setEditMode(false);
                      populateFormFromRow(openRow);
                      setValidationErrors([]);
                    }}
                  >
                    Cancel
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Action / RAP Function Parameter Modal */}
      <Dialog
        open={Boolean(pendingAction)}
        headerText={pendingAction?.label || 'Operation Parameters'}
        onClose={() => setPendingAction(null)}
        footer={
          <Bar
            endContent={
              <>
                <Button design="Transparent" onClick={() => setPendingAction(null)}>
                  Cancel
                </Button>
                <Button
                  design="Emphasized"
                  onClick={() => {
                    if (!pendingAction) return;
                    const typedBody: Record<string, unknown> = {};
                    for (const p of pendingAction.params) {
                      const raw = actionParamValues[p.name] ?? '';
                      typedBody[p.name] =
                        p.edmType === 'Edm.Int32' ||
                        p.edmType === 'Edm.Int64' ||
                        p.edmType === 'Edm.Decimal'
                          ? Number(raw)
                          : raw;
                    }
                    const pa = pendingAction;
                    const rawVals = { ...actionParamValues };
                    setPendingAction(null);
                    if (pa.kind === 'bound-action' && pa.targetRow) {
                      void executeBoundActionNow(pa.name, pa.targetRow, typedBody);
                    } else if (pa.kind === 'static-action') {
                      void executeStaticActionNow(pa.name, typedBody);
                    } else {
                      const fnOp = rapFunctions.find(
                        (f) => f.name.toUpperCase() === pa.name.toUpperCase()
                      );
                      if (fnOp) {
                        void executeRapFunctionNow(fnOp, rawVals, pa.targetRow);
                      }
                    }
                  }}
                  data-testid="fiori-action-param-confirm"
                >
                  {pendingAction?.label || 'Execute'}
                </Button>
              </>
            }
          />
        }
      >
        <div
          style={{
            padding: '14px 18px',
            minWidth: 320,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          {(pendingAction?.params ?? []).map((p) => (
            <div key={p.name}>
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                {humanizeFieldName(p.displayName)}
              </div>
              <Input
                type={
                  p.edmType === 'Edm.Int32' ||
                  p.edmType === 'Edm.Int64' ||
                  p.edmType === 'Edm.Decimal'
                    ? 'Number'
                    : 'Text'
                }
                value={actionParamValues[p.name] ?? ''}
                onInput={(e) =>
                  setActionParamValues((prev) => ({ ...prev, [p.name]: e.target.value }))
                }
                style={{ width: '100%' }}
                data-testid={`fiori-action-param-${p.name}`}
              />
            </div>
          ))}
        </div>
      </Dialog>

      {/* Value Help Dialog (`@Consumption.valueHelpDefinition`) */}
      <Dialog
        open={Boolean(vhModal)}
        headerText={
          vhModal
            ? `Select ${humanizeFieldName(vhModal.field.displayName)} (${vhModal.def.entityName})`
            : 'Value Help'
        }
        onClose={() => setVhModal(null)}
        style={{ width: 'min(640px, 92vw)' }}
        footer={
          <Bar
            endContent={
              <Button design="Transparent" onClick={() => setVhModal(null)}>
                Close
              </Button>
            }
          />
        }
      >
        {vhModal && (
          <div style={{ padding: '12px 16px' }}>
            <Input
              placeholder="Filter values…"
              value={vhModal.filter}
              onInput={(e) =>
                setVhModal((prev) => (prev ? { ...prev, filter: e.target.value } : null))
              }
              style={{ width: '100%', marginBottom: 10 }}
            />
            <div style={{ maxHeight: 320, overflow: 'auto' }}>
              <table className="horizon-data-table" style={{ marginBottom: 0 }}>
                <thead>
                  <tr>
                    {vhModal.columns.map((c) => (
                      <th key={c}>{c}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {vhModal.rows
                    .filter((r) => {
                      const q = vhModal.filter.trim().toLowerCase();
                      return !q || r.some((cell) => cell.toLowerCase().includes(q));
                    })
                    .map((r, rIdx) => {
                      const colIdx = Math.max(
                        0,
                        vhModal.columns.findIndex(
                          (c) => normId(c) === normId(vhModal.def.element)
                        )
                      );
                      return (
                        <tr
                          key={rIdx}
                          style={{ cursor: 'pointer' }}
                          onClick={() => {
                            const chosen = r[colIdx] ?? r[0] ?? '';
                            setFormDraft((prev) => ({
                              ...prev,
                              [vhModal.field.jsonName]: chosen,
                            }));
                            setVhModal(null);
                          }}
                        >
                          {r.map((cell, cIdx) => (
                            <td key={cIdx}>{cell}</td>
                          ))}
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
