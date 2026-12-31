import { useMemo, useState } from 'react';
import { Button } from '@ui5/webcomponents-react/Button';
import { Input } from '@ui5/webcomponents-react/Input';
import { MessageStrip } from '@ui5/webcomponents-react/MessageStrip';
import { Option } from '@ui5/webcomponents-react/Option';
import { Select } from '@ui5/webcomponents-react/Select';
import { Tag } from '@ui5/webcomponents-react/Tag';
import '@ui5/webcomponents-icons/dist/connected.js';
import '@ui5/webcomponents-icons/dist/disconnected.js';
import '@ui5/webcomponents-icons/dist/paper-plane.js';
import '@ui5/webcomponents-icons/dist/copy.js';
import '@ui5/webcomponents-icons/dist/add.js';
import '@ui5/webcomponents-icons/dist/delete.js';
import type { ODataServiceInfo, ServiceEntityInfo } from '../types/playground';
import { parseCsdlMetadata, type ParsedCsdlMetadata } from '../lib/ide-helpers';
import { wasmClient } from '../lib/wasm-client';
import {
  computeFilesSignature,
  usePlaygroundStore,
  type CustomHeaderRow,
} from '../store/usePlaygroundStore';

type ResponseSubTab = 'body' | 'headers' | 'deltas' | 'events' | 'console';
type TesterMode = 'tester' | 'metadata';

const TIMEZONE_OPTIONS = [
  'UTC',
  'Europe/Berlin',
  'America/New_York',
  'America/Los_Angeles',
  'Asia/Singapore',
  'Asia/Tokyo',
];

const USER_PRESETS = ['DEVELOPER', 'ADMIN', 'TRAVEL_MGR', 'AUDITOR'];

function formatResponseBody(body: string, contentType = ''): string {
  const trimmed = body.trim();
  if (!trimmed) return '(empty response body)';
  if (
    contentType.toLowerCase().includes('json') ||
    trimmed.startsWith('{') ||
    trimmed.startsWith('[')
  ) {
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch {
      return body;
    }
  }
  return body;
}

function buildSamplePostBody(ent: ServiceEntityInfo): string {
  if (ent.alias.toLowerCase().includes('travel') || ent.entityName.includes('TRAVEL')) {
    return JSON.stringify(
      {
        AgencyId: '070001',
        CustomerId: '000001',
        BeginDate: '2027-07-01',
        EndDate: '2027-07-10',
        BookingFee: 25,
        TotalPrice: 1450,
        CurrencyCode: 'EUR',
        Description: 'Created via OData V4 Service Binding',
      },
      null,
      2
    );
  }
  return JSON.stringify({}, null, 2);
}

function buildSampleBatchBody(srv: ODataServiceInfo | undefined): string {
  const firstAlias = srv?.entities[0]?.alias || 'Travel';
  return JSON.stringify(
    {
      requests: [
        {
          id: '1',
          method: 'GET',
          url: `${firstAlias}?$top=3&$count=true`,
          headers: { Accept: 'application/json' },
        },
        {
          id: '2',
          method: 'GET',
          url: `$metadata`,
          headers: { Accept: 'application/xml' },
        },
      ],
    },
    null,
    2
  );
}

function extractFirstKeyFromLastResponse(
  body: string | undefined,
  keyField: string
): string | null {
  if (!body) return null;
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    const row = Array.isArray(parsed.value)
      ? (parsed.value[0] as Record<string, unknown> | undefined)
      : parsed;
    if (!row || typeof row !== 'object') return null;
    const norm = keyField.replace(/_/g, '').toUpperCase();
    for (const [k, v] of Object.entries(row)) {
      if (k.replace(/_/g, '').toUpperCase() === norm && v != null && String(v).trim() !== '') {
        return String(v);
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function ServicesPanel() {
  const files = usePlaygroundStore((s) => s.files);
  const busyAction = usePlaygroundStore((s) => s.busyAction);
  const dirtyTables = usePlaygroundStore((s) => s.dirtyTables);
  const publishedProgramId = usePlaygroundStore((s) => s.publishedProgramId);
  const publishedFilesSignature = usePlaygroundStore((s) => s.publishedFilesSignature);
  const publishedServices = usePlaygroundStore((s) => s.publishedServices);
  const publishedHttpHandlers = usePlaygroundStore((s) => s.publishedHttpHandlers);
  const serviceRequestKind = usePlaygroundStore((s) => s.serviceRequestKind);
  const selectedODataService = usePlaygroundStore((s) => s.selectedODataService);
  const selectedHttpHandler = usePlaygroundStore((s) => s.selectedHttpHandler);
  const serviceMethod = usePlaygroundStore((s) => s.serviceMethod);
  const servicePath = usePlaygroundStore((s) => s.servicePath);
  const serviceRoles = usePlaygroundStore((s) => s.serviceRoles);
  const serviceBody = usePlaygroundStore((s) => s.serviceBody);
  const serviceHeaders = usePlaygroundStore((s) => s.serviceHeaders);
  const runtimeUser = usePlaygroundStore((s) => s.runtimeUser);
  const runtimeDate = usePlaygroundStore((s) => s.runtimeDate);
  const runtimeTimezone = usePlaygroundStore((s) => s.runtimeTimezone);
  const lastServiceResult = usePlaygroundStore((s) => s.lastServiceResult);
  const lastServiceElapsedMs = usePlaygroundStore((s) => s.lastServiceElapsedMs);
  const serviceHistory = usePlaygroundStore((s) => s.serviceHistory);

  const publishServices = usePlaygroundStore((s) => s.publishServices);
  const unpublishServices = usePlaygroundStore((s) => s.unpublishServices);
  const sendServiceRequest = usePlaygroundStore((s) => s.sendServiceRequest);
  const resetSandboxDb = usePlaygroundStore((s) => s.resetSandboxDb);
  const setServiceRequestDraft = usePlaygroundStore((s) => s.setServiceRequestDraft);
  const setRuntimeContext = usePlaygroundStore((s) => s.setRuntimeContext);
  const setServiceHeaders = usePlaygroundStore((s) => s.setServiceHeaders);
  const runDataPreview = usePlaygroundStore((s) => s.runDataPreview);
  const openFioriPreview = usePlaygroundStore((s) => s.openFioriPreview);
  const loadStarter = usePlaygroundStore((s) => s.loadStarter);
  const setToastMessage = usePlaygroundStore((s) => s.setToastMessage);

  const [respTab, setRespTab] = useState<ResponseSubTab>('body');
  const [testerMode, setTesterMode] = useState<TesterMode>('tester');
  const [headersEditorOpen, setHeadersEditorOpen] = useState(false);
  const [parsedMeta, setParsedMeta] = useState<ParsedCsdlMetadata | null>(null);
  const [metaLoading, setMetaLoading] = useState(false);
  const [expandedTypes, setExpandedTypes] = useState<Record<string, boolean>>({});

  const currentSig = useMemo(() => computeFilesSignature(files), [files]);
  const isPublished = publishedProgramId !== null;
  const isStale = isPublished && publishedFilesSignature !== currentSig;
  const hasAnyService = publishedServices.length > 0 || publishedHttpHandlers.length > 0;

  const activeODataService = useMemo(
    () =>
      publishedServices.find((x) => x.name === selectedODataService) || publishedServices[0],
    [publishedServices, selectedODataService]
  );

  const responseContentType =
    lastServiceResult?.response.headers['Content-Type'] ||
    lastServiceResult?.response.headers['content-type'] ||
    '';

  const formattedBody = useMemo(
    () =>
      lastServiceResult
        ? formatResponseBody(lastServiceResult.response.body, responseContentType)
        : '',
    [lastServiceResult, responseContentType]
  );

  const headerEntries = useMemo(
    () => (lastServiceResult ? Object.entries(lastServiceResult.response.headers) : []),
    [lastServiceResult]
  );

  const deltas = lastServiceResult?.tableDeltas ?? [];
  const totalDeltaRows = deltas.reduce(
    (sum, d) => sum + d.inserted.length + d.updated.length + d.deleted.length,
    0
  );
  const rapEvents = lastServiceResult?.rapEvents ?? [];

  const statusDesign = !lastServiceResult
    ? 'Neutral'
    : lastServiceResult.response.status < 300
    ? 'Positive'
    : lastServiceResult.response.status < 500
    ? 'Critical'
    : 'Negative';

  const copyResponseBody = async () => {
    if (!formattedBody) return;
    try {
      await navigator.clipboard.writeText(formattedBody);
      setToastMessage('Copied response body to clipboard.');
    } catch {
      setToastMessage('Could not copy response body.');
    }
  };

  const openMetadataExplorer = async (srv?: ODataServiceInfo) => {
    const targetSrv = srv || activeODataService;
    setTesterMode('metadata');
    if (!targetSrv || publishedProgramId === null) return;
    setMetaLoading(true);
    try {
      const { data } = await wasmClient.handleOdata({
        programId: publishedProgramId,
        serviceName: targetSrv.name,
        request: { method: 'GET', path: `${targetSrv.basePath}/$metadata` },
      });
      if (data.result?.ok && data.result.response.body) {
        const parsed = parseCsdlMetadata(data.result.response.body);
        setParsedMeta(parsed);
        const initExpand: Record<string, boolean> = {};
        for (const et of parsed.entityTypes) initExpand[et.name] = true;
        setExpandedTypes(initExpand);
      }
    } finally {
      setMetaLoading(false);
    }
  };

  const addHeaderRow = (key = '', value = '') => {
    const existingIdx = key
      ? serviceHeaders.findIndex((h) => h.key.toLowerCase() === key.toLowerCase())
      : -1;
    if (existingIdx >= 0) {
      setServiceHeaders(
        serviceHeaders.map((h, i) => (i === existingIdx ? { key, value } : h))
      );
    } else {
      setServiceHeaders([...serviceHeaders, { key, value }]);
    }
    setHeadersEditorOpen(true);
  };

  const updateHeaderRow = (idx: number, patch: Partial<CustomHeaderRow>) => {
    setServiceHeaders(serviceHeaders.map((h, i) => (i === idx ? { ...h, ...patch } : h)));
  };

  const removeHeaderRow = (idx: number) => {
    setServiceHeaders(serviceHeaders.filter((_, i) => i !== idx));
  };

  const activateBatchMode = () => {
    const srv = activeODataService;
    if (!srv) return;
    setTesterMode('tester');
    setServiceRequestDraft({
      kind: 'odata',
      selectedODataService: srv.name,
      method: 'POST',
      path: `${srv.basePath}/$batch`,
      body: buildSampleBatchBody(srv),
    });
  };

  return (
    <div className="services-panel" data-testid="services-panel">
      {/* 1. ADT-Style Service Binding Header */}
      <div className="services-card">
        <div className="services-card-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span className="services-section-title">Service Binding (OData V4 &amp; ICM HTTP)</span>
            {!isPublished ? (
              <Tag design="Neutral" hideStateIcon data-testid="service-binding-status">
                Not Published
              </Tag>
            ) : isStale ? (
              <Tag design="Critical" hideStateIcon data-testid="service-binding-status">
                Stale — Republish
              </Tag>
            ) : (
              <Tag design="Positive" hideStateIcon data-testid="service-binding-status">
                Published (Live WASM)
              </Tag>
            )}
            {dirtyTables.length > 0 && (
              <Tag design="Information" hideStateIcon data-testid="sandbox-db-dirty-tag">
                DB modified: {dirtyTables.join(', ')}
              </Tag>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <Button
              design="Emphasized"
              icon="connected"
              disabled={busyAction !== null}
              onClick={() => void publishServices()}
              data-testid="btn-publish-services"
            >
              {isPublished ? 'Republish' : 'Publish'}
            </Button>
            {isPublished && (
              <Button
                design="Transparent"
                icon="disconnected"
                disabled={busyAction !== null}
                onClick={() => void unpublishServices()}
                data-testid="btn-unpublish-services"
              >
                Unpublish
              </Button>
            )}
            <Button
              design="Transparent"
              disabled={busyAction !== null || dirtyTables.length === 0}
              onClick={() => void resetSandboxDb()}
              tooltip="Reset in-memory /DMO/ Sandbox DB back to initial seed rows"
              data-testid="btn-reset-sandbox-db"
            >
              Reset Sandbox DB
            </Button>
          </div>
        </div>

        {!isPublished ? (
          <div style={{ fontSize: 12.5, color: 'var(--ide-muted)', marginTop: 6 }}>
            Click <b>Publish</b> to compile your CDS Service Definitions (<code>SRVD</code>) and{' '}
            <code>IF_HTTP_SERVICE_EXTENSION</code> handlers into the in-browser WebAssembly service
            binding.
          </div>
        ) : !hasAnyService ? (
          <div style={{ marginTop: 8 }}>
            <MessageStrip design="Information" hideCloseButton>
              No CDS <code>DEFINE SERVICE</code> (<code>.srvd.srvdsrv</code>) or{' '}
              <code>IF_HTTP_SERVICE_EXTENSION</code> class found in this workspace.
            </MessageStrip>
            <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
              <Button
                design="Default"
                onClick={() => void loadStarter('rap-odata-v4-service')}
                data-testid="btn-load-odata-starter"
              >
                Load RAP OData V4 Service Example
              </Button>
              <Button
                design="Default"
                onClick={() => void loadStarter('abap-http-service')}
                data-testid="btn-load-http-starter"
              >
                Load ICM HTTP Service Example
              </Button>
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 10 }}>
            {/* Published OData V4 Services */}
            {publishedServices.map((srv) => (
              <div
                key={srv.name}
                className="service-binding-box"
                data-testid={`odata-service-${srv.name}`}
              >
                <div className="service-binding-row">
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 13 }}>
                      OData V4 · <code>{srv.displayName}</code>
                      {srv.label ? (
                        <span style={{ fontWeight: 400, color: 'var(--ide-muted)', marginLeft: 8 }}>
                          {srv.label}
                        </span>
                      ) : null}
                    </div>
                    <div
                      style={{
                        fontFamily: 'var(--ide-mono)',
                        fontSize: 11.5,
                        color: 'var(--ide-muted)',
                      }}
                    >
                      Service URL: {srv.basePath}/
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <Button
                      design="Transparent"
                      onClick={() => {
                        setTesterMode('tester');
                        void sendServiceRequest({
                          kind: 'odata',
                          target: srv.name,
                          method: 'GET',
                          path: `${srv.basePath}/`,
                        });
                      }}
                      data-testid={`btn-srv-doc-${srv.name}`}
                    >
                      Service Doc
                    </Button>
                    <Button
                      design="Transparent"
                      onClick={() => {
                        setTesterMode('tester');
                        void sendServiceRequest({
                          kind: 'odata',
                          target: srv.name,
                          method: 'GET',
                          path: `${srv.basePath}/$metadata`,
                        });
                      }}
                      data-testid={`btn-srv-metadata-${srv.name}`}
                    >
                      $metadata XML
                    </Button>
                    <Button
                      design="Transparent"
                      onClick={() => void openMetadataExplorer(srv)}
                      data-testid={`btn-srv-meta-explorer-${srv.name}`}
                    >
                      $metadata Explorer
                    </Button>
                  </div>
                </div>

                <table className="horizon-data-table" style={{ marginTop: 8, marginBottom: 0 }}>
                  <thead>
                    <tr>
                      <th>Entity Set</th>
                      <th>CDS Entity</th>
                      <th>Capabilities</th>
                      <th>Quick Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {srv.entities.map((ent) => (
                      <tr key={ent.alias}>
                        <td style={{ fontWeight: 700 }}>{ent.alias}</td>
                        <td>
                          <code>{ent.entityName}</code>
                          {ent.keys.length > 0 && (
                            <div style={{ fontSize: 11, color: 'var(--ide-muted)' }}>
                              Keys: {ent.keys.join(', ')}
                            </div>
                          )}
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                            {ent.hasBdef && (
                              <Tag design="Positive" hideStateIcon>
                                RAP BDEF
                              </Tag>
                            )}
                            {ent.hasDcl && (
                              <Tag design="Information" hideStateIcon>
                                DCL Auth
                              </Tag>
                            )}
                            {!ent.hasBdef && !ent.hasDcl && (
                              <Tag design="Neutral" hideStateIcon>
                                Read-Only
                              </Tag>
                            )}
                          </div>
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                            <Button
                              design="Emphasized"
                              onClick={() => void openFioriPreview(srv.name, ent.alias)}
                              data-testid={`btn-fiori-preview-${ent.alias}`}
                            >
                              Preview Fiori App
                            </Button>
                            <Button
                              design="Default"
                              onClick={() => {
                                setTesterMode('tester');
                                void sendServiceRequest({
                                  kind: 'odata',
                                  target: srv.name,
                                  method: 'GET',
                                  path: `${srv.basePath}/${ent.alias}?$count=true`,
                                });
                              }}
                              data-testid={`btn-odata-get-${ent.alias}`}
                            >
                              GET
                            </Button>
                            {ent.hasBdef && (
                              <Button
                                design="Transparent"
                                onClick={() => {
                                  setTesterMode('tester');
                                  setServiceRequestDraft({
                                    kind: 'odata',
                                    selectedODataService: srv.name,
                                    method: 'POST',
                                    path: `${srv.basePath}/${ent.alias}`,
                                    body: buildSamplePostBody(ent),
                                  });
                                }}
                                data-testid={`btn-odata-post-tpl-${ent.alias}`}
                              >
                                POST Template
                              </Button>
                            )}
                            {ent.actions.map((act) => {
                              const firstKey =
                                (ent.keys[0] &&
                                  extractFirstKeyFromLastResponse(
                                    lastServiceResult?.response.body,
                                    ent.keys[0]
                                  )) ||
                                '00000001';
                              return (
                                <Button
                                  key={act}
                                  design="Transparent"
                                  onClick={() => {
                                    setTesterMode('tester');
                                    setServiceRequestDraft({
                                      kind: 'odata',
                                      selectedODataService: srv.name,
                                      method: 'POST',
                                      path: `${srv.basePath}/${ent.alias}('${firstKey}')/${act}`,
                                      body: '{}',
                                    });
                                  }}
                                  data-testid={`btn-odata-act-${act}`}
                                >
                                  {act}
                                </Button>
                              );
                            })}
                            <Button
                              design="Transparent"
                              onClick={() => void runDataPreview(ent.entityName)}
                            >
                              F8 Preview
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}

            {/* Published ICM / HTTP Handlers */}
            {publishedHttpHandlers.map((cls) => (
              <div
                key={cls}
                className="service-binding-box"
                data-testid={`http-handler-${cls}`}
              >
                <div className="service-binding-row">
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 13 }}>
                      ICM HTTP Handler · <code>{cls}</code>
                    </div>
                    <div
                      style={{
                        fontFamily: 'var(--ide-mono)',
                        fontSize: 11.5,
                        color: 'var(--ide-muted)',
                      }}
                    >
                      Interface: IF_HTTP_SERVICE_EXTENSION · Endpoint: /http/{cls.toLowerCase()}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <Button
                      design="Default"
                      onClick={() => {
                        setTesterMode('tester');
                        void sendServiceRequest({
                          kind: 'http',
                          target: cls,
                          method: 'GET',
                          path: '/flights',
                        });
                      }}
                      data-testid={`btn-http-get-${cls}`}
                    >
                      GET /flights
                    </Button>
                    <Button
                      design="Transparent"
                      onClick={() => {
                        setTesterMode('tester');
                        void sendServiceRequest({
                          kind: 'http',
                          target: cls,
                          method: 'GET',
                          path: '/flights?carrier=LH',
                        });
                      }}
                    >
                      ?carrier=LH
                    </Button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 2. Runtime Context (`sy-uname`, `X-Roles`, Date, Timezone) */}
      <div className="services-card" data-testid="runtime-context-card">
        <div className="services-card-header" style={{ marginBottom: 8 }}>
          <span className="services-section-title">
            Runtime Context (Shared across OData, HTTP, F9 Console, /h Debugger &amp; F8 Preview)
          </span>
        </div>
        <div className="services-context-grid">
          <div className="fiori-filter-item">
            <label>
              User (<code>sy-uname</code>)
            </label>
            <div style={{ display: 'flex', gap: 4 }}>
              <Input
                accessibleName="sy-uname User"
                value={runtimeUser}
                onInput={(e) => setRuntimeContext({ user: e.target.value })}
                placeholder="DEVELOPER"
                style={{ flex: 1, fontFamily: 'var(--ide-mono)' }}
                data-testid="input-runtime-user"
              />
              <Select
                accessibleName="User Presets"
                style={{ width: 92 }}
                onChange={(e) => {
                  const u = e.detail.selectedOption?.getAttribute('data-user');
                  if (u) setRuntimeContext({ user: u });
                }}
              >
                {USER_PRESETS.map((u) => (
                  <Option key={u} data-user={u} selected={runtimeUser.toUpperCase() === u}>
                    {u}
                  </Option>
                ))}
              </Select>
            </div>
          </div>

          <div className="fiori-filter-item">
            <label>
              DCL Roles (<code>X-Roles</code>)
            </label>
            <Input
              accessibleName="DCL Authorization Roles"
              value={serviceRoles}
              onInput={(e) => setServiceRequestDraft({ roles: e.target.value })}
              placeholder="*  or  ZAGENCY:AGENCY=070001"
              style={{ width: '100%', fontFamily: 'var(--ide-mono)' }}
              data-testid="input-service-roles"
            />
          </div>

          <div className="fiori-filter-item" style={{ minWidth: 130 }}>
            <label>
              System Date (<code>sy-datum</code>)
            </label>
            <Input
              accessibleName="System Date Override"
              value={runtimeDate}
              onInput={(e) => setRuntimeContext({ date: e.target.value })}
              placeholder="YYYY-MM-DD (default)"
              style={{ width: '100%', fontFamily: 'var(--ide-mono)' }}
              data-testid="input-runtime-date"
            />
          </div>

          <div className="fiori-filter-item" style={{ minWidth: 135 }}>
            <label>Timezone</label>
            <Select
              accessibleName="Runtime Timezone"
              style={{ width: '100%' }}
              onChange={(e) => {
                const tz = e.detail.selectedOption?.getAttribute('data-tz');
                if (tz) setRuntimeContext({ timezone: tz });
              }}
            >
              {TIMEZONE_OPTIONS.map((tz) => (
                <Option key={tz} data-tz={tz} selected={runtimeTimezone === tz}>
                  {tz}
                </Option>
              ))}
            </Select>
          </div>
        </div>
      </div>

      {/* 3. Interactive HTTP / OData Request Tester OR Structured `$metadata` Explorer */}
      {isPublished && hasAnyService && (
        <div className="services-card">
          <div className="services-card-header" style={{ marginBottom: 8 }}>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              <button
                type="button"
                className={`services-subtab-btn ${testerMode === 'tester' ? 'active' : ''}`}
                onClick={() => setTesterMode('tester')}
                data-testid="btn-mode-tester"
              >
                HTTP / OData Tester
              </button>
              {publishedServices.length > 0 && (
                <button
                  type="button"
                  className={`services-subtab-btn ${testerMode === 'metadata' ? 'active' : ''}`}
                  onClick={() => void openMetadataExplorer()}
                  data-testid="btn-mode-metadata"
                >
                  $metadata Explorer
                </button>
              )}
            </div>
            {testerMode === 'tester' && publishedServices.length > 0 && (
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className={`services-subtab-btn ${servicePath.includes('$batch') ? 'active' : ''}`}
                  onClick={activateBatchMode}
                  data-testid="btn-batch-mode"
                >
                  $batch Mode
                </button>
                <button
                  type="button"
                  className={`services-subtab-btn ${headersEditorOpen ? 'active' : ''}`}
                  onClick={() => setHeadersEditorOpen((v) => !v)}
                  data-testid="btn-toggle-custom-headers"
                >
                  Headers ({serviceHeaders.length})
                </button>
              </div>
            )}
          </div>

          {testerMode === 'tester' && (
            <>
              <div className="services-tester-row">
                <Select
                  accessibleName="Target Service"
                  style={{ minWidth: 165 }}
                  onChange={(e) => {
                    const raw = e.detail.selectedOption?.getAttribute('data-target') || '';
                    const [k, name] = raw.split(':');
                    if (k === 'odata' && name) {
                      const srv = publishedServices.find((x) => x.name === name);
                      const firstEnt = srv?.entities[0];
                      setServiceRequestDraft({
                        kind: 'odata',
                        selectedODataService: name,
                        path: srv
                          ? firstEnt
                            ? `${srv.basePath}/${firstEnt.alias}`
                            : `${srv.basePath}/`
                          : '/',
                      });
                    } else if (k === 'http' && name) {
                      setServiceRequestDraft({
                        kind: 'http',
                        selectedHttpHandler: name,
                        path: '/flights',
                      });
                    }
                  }}
                >
                  {publishedServices.map((srv) => (
                    <Option
                      key={`odata:${srv.name}`}
                      data-target={`odata:${srv.name}`}
                      selected={serviceRequestKind === 'odata' && selectedODataService === srv.name}
                    >
                      OData: {srv.displayName}
                    </Option>
                  ))}
                  {publishedHttpHandlers.map((cls) => (
                    <Option
                      key={`http:${cls}`}
                      data-target={`http:${cls}`}
                      selected={serviceRequestKind === 'http' && selectedHttpHandler === cls}
                    >
                      HTTP: {cls}
                    </Option>
                  ))}
                </Select>

                <Select
                  accessibleName="HTTP Method"
                  style={{ width: 102 }}
                  onChange={(e) => {
                    const m = (e.detail.selectedOption?.getAttribute('data-method') || 'GET') as
                      | 'GET'
                      | 'POST'
                      | 'PATCH'
                      | 'DELETE';
                    setServiceRequestDraft({ method: m });
                  }}
                >
                  {(['GET', 'POST', 'PATCH', 'DELETE'] as const).map((m) => (
                    <Option key={m} data-method={m} selected={serviceMethod === m}>
                      {m}
                    </Option>
                  ))}
                </Select>

                <Input
                  accessibleName="Request Path and Query"
                  value={servicePath}
                  onInput={(e) => setServiceRequestDraft({ path: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void sendServiceRequest();
                  }}
                  placeholder="/odata/v4/ZUI_Travel_O4/Travel?$search=EUR&$count=true"
                  style={{ flex: 1, minWidth: 220, fontFamily: 'var(--ide-mono)' }}
                  data-testid="input-service-path"
                />

                <Button
                  design="Emphasized"
                  icon="paper-plane"
                  disabled={busyAction !== null}
                  onClick={() => void sendServiceRequest()}
                  data-testid="btn-send-service-req"
                >
                  Send
                </Button>
              </div>

              {/* Custom HTTP Headers Editor */}
              {headersEditorOpen && (
                <div className="services-headers-editor" data-testid="custom-headers-editor">
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 6,
                      flexWrap: 'wrap',
                      marginBottom: 6,
                    }}
                  >
                    <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ide-muted)' }}>
                      Custom HTTP Headers
                    </span>
                    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="services-subtab-btn"
                        onClick={() => addHeaderRow('If-Match', '*')}
                      >
                        + If-Match
                      </button>
                      <button
                        type="button"
                        className="services-subtab-btn"
                        onClick={() => addHeaderRow('If-None-Match', '*')}
                      >
                        + If-None-Match
                      </button>
                      <button
                        type="button"
                        className="services-subtab-btn"
                        onClick={() => addHeaderRow('Prefer', 'return=representation')}
                      >
                        + Prefer
                      </button>
                      <Button design="Transparent" icon="add" onClick={() => addHeaderRow('', '')}>
                        Add
                      </Button>
                    </div>
                  </div>
                  {serviceHeaders.length === 0 ? (
                    <div style={{ fontSize: 11.5, color: 'var(--ide-muted)' }}>
                      No custom headers set. Click a preset or <b>Add</b> above.
                    </div>
                  ) : (
                    serviceHeaders.map((row, idx) => (
                      <div
                        key={idx}
                        style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 4 }}
                      >
                        <Input
                          placeholder="Header Name (e.g. If-Match)"
                          value={row.key}
                          onInput={(e) => updateHeaderRow(idx, { key: e.target.value })}
                          style={{ width: 175, fontFamily: 'var(--ide-mono)' }}
                        />
                        <Input
                          placeholder="Header Value"
                          value={row.value}
                          onInput={(e) => updateHeaderRow(idx, { value: e.target.value })}
                          style={{ flex: 1, fontFamily: 'var(--ide-mono)' }}
                        />
                        <Button
                          design="Transparent"
                          icon="delete"
                          onClick={() => removeHeaderRow(idx)}
                        />
                      </div>
                    ))
                  )}
                </div>
              )}

              {(serviceMethod === 'POST' || serviceMethod === 'PATCH') && (
                <div style={{ marginTop: 8 }}>
                  <div
                    style={{
                      fontSize: 11.5,
                      fontWeight: 600,
                      color: 'var(--ide-muted)',
                      marginBottom: 4,
                    }}
                  >
                    {servicePath.includes('$batch')
                      ? 'OData V4 JSON $batch Payload'
                      : 'JSON Request Body'}
                  </div>
                  <textarea
                    className="services-json-textarea"
                    rows={8}
                    value={serviceBody}
                    onChange={(e) => setServiceRequestDraft({ body: e.target.value })}
                    spellCheck={false}
                    data-testid="textarea-service-body"
                  />
                </div>
              )}
            </>
          )}

          {/* Structured `$metadata` Explorer Tree */}
          {testerMode === 'metadata' && (
            <div className="metadata-explorer" data-testid="metadata-explorer">
              {metaLoading ? (
                <div style={{ fontSize: 12.5, color: 'var(--ide-muted)' }}>
                  Parsing CSDL 4.0 $metadata…
                </div>
              ) : !parsedMeta ? (
                <div style={{ fontSize: 12.5, color: 'var(--ide-muted)' }}>
                  Click <b>$metadata Explorer</b> on a published OData V4 service to inspect its
                  CSDL schema tree.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ fontSize: 12, fontFamily: 'var(--ide-mono)' }}>
                    <b>Namespace:</b> {parsedMeta.namespace || '(default)'} ·{' '}
                    {parsedMeta.entitySets.length} EntitySet(s) · {parsedMeta.actions.length}{' '}
                    Action(s) · {parsedMeta.functions.length} Function(s)
                  </div>

                  {/* EntitySets */}
                  <div>
                    <div className="horizon-section-caption">
                      EntitySets ({parsedMeta.entitySets.length})
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {parsedMeta.entitySets.map((es) => (
                        <button
                          key={es.name}
                          type="button"
                          className="services-subtab-btn"
                          onClick={() => {
                            if (!activeODataService) return;
                            setTesterMode('tester');
                            void sendServiceRequest({
                              kind: 'odata',
                              target: activeODataService.name,
                              method: 'GET',
                              path: `${activeODataService.basePath}/${es.name}?$count=true`,
                            });
                          }}
                        >
                          <b>{es.name}</b> → {es.entityType}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* EntityTypes Tree */}
                  <div>
                    <div className="horizon-section-caption">
                      EntityTypes ({parsedMeta.entityTypes.length})
                    </div>
                    {parsedMeta.entityTypes.map((et) => {
                      const isExp = expandedTypes[et.name] ?? false;
                      return (
                        <div key={et.name} className="meta-tree-node">
                          <button
                            type="button"
                            className="meta-tree-toggle"
                            onClick={() =>
                              setExpandedTypes((prev) => ({ ...prev, [et.name]: !isExp }))
                            }
                          >
                            <span>
                              {isExp ? '▾' : '▸'} <b>{et.name}</b>
                            </span>
                            <span style={{ color: 'var(--ide-muted)', fontSize: 11 }}>
                              {et.properties.length} props · {et.navigationProperties.length} nav
                            </span>
                          </button>
                          {isExp && (
                            <div className="meta-tree-children">
                              {et.properties.map((p) => (
                                <div key={p.name} className="meta-tree-leaf">
                                  <span>
                                    {p.isKey && (
                                      <span className="ide-tree-badge" style={{ marginRight: 5 }}>
                                        KEY
                                      </span>
                                    )}
                                    <b>{p.name}</b>
                                  </span>
                                  <span style={{ color: 'var(--tok-type)' }}>{p.type}</span>
                                </div>
                              ))}
                              {et.navigationProperties.map((np) => (
                                <div key={np.name} className="meta-tree-leaf">
                                  <span>
                                    <span className="ide-tree-badge" style={{ marginRight: 5 }}>
                                      NAV
                                    </span>
                                    <b>{np.name}</b>
                                  </span>
                                  <span style={{ color: 'var(--ide-brand)' }}>
                                    {np.isCollection ? `Collection(${np.targetType})` : np.targetType}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Actions & Functions */}
                  {(parsedMeta.actions.length > 0 || parsedMeta.functions.length > 0) && (
                    <div>
                      <div className="horizon-section-caption">
                        Actions ({parsedMeta.actions.length}) &amp; Functions (
                        {parsedMeta.functions.length})
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {[...parsedMeta.actions, ...parsedMeta.functions].map((op) => {
                          const targetSet =
                            parsedMeta.entitySets.find(
                              (es) => es.entityType === op.bindingEntityType
                            )?.name || activeODataService?.entities[0]?.alias;
                          return (
                            <div key={`${op.kind}:${op.name}`} className="meta-tree-leaf">
                              <span>
                                <span className="ide-tree-badge" style={{ marginRight: 6 }}>
                                  {op.kind === 'function' ? 'FUNC' : 'ACT'}
                                </span>
                                <b>{op.name}</b>
                                {op.isCollectionBound && (
                                  <span style={{ marginLeft: 6, fontSize: 11, color: 'var(--ide-muted)' }}>
                                    (static / collection)
                                  </span>
                                )}
                                {op.parameters.length > 0 && (
                                  <span style={{ marginLeft: 6, fontSize: 11, color: 'var(--ide-muted)' }}>
                                    ({op.parameters.map((p) => `${p.name}: ${p.type}`).join(', ')})
                                  </span>
                                )}
                              </span>
                              <button
                                type="button"
                                className="services-subtab-btn"
                                onClick={() => {
                                  if (!activeODataService || !targetSet) return;
                                  const ns = parsedMeta.namespace ? `${parsedMeta.namespace}.` : '';
                                  const method = op.kind === 'function' ? 'GET' : 'POST';
                                  const path = op.isCollectionBound
                                    ? `${activeODataService.basePath}/${targetSet}/${ns}${op.name}${op.kind === 'function' ? '()' : ''}`
                                    : `${activeODataService.basePath}/${targetSet}('00000001')/${ns}${op.name}${op.kind === 'function' ? '()' : ''}`;
                                  setTesterMode('tester');
                                  setServiceRequestDraft({
                                    kind: 'odata',
                                    selectedODataService: activeODataService.name,
                                    method,
                                    path,
                                    body: method === 'POST' ? '{}' : serviceBody,
                                  });
                                }}
                              >
                                Try
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 4. Response Inspector (Body, Headers, DB Deltas, RAP Events, Console) */}
      {lastServiceResult && (
        <div className="services-card" data-testid="service-response-card">
          <div className="services-card-header">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Tag design={statusDesign} hideStateIcon data-testid="service-response-status">
                HTTP {lastServiceResult.response.status} {lastServiceResult.response.reason}
              </Tag>
              {lastServiceElapsedMs !== null && (
                <Tag design="Neutral" hideStateIcon>
                  {lastServiceElapsedMs} ms · {lastServiceResult.fuelUsed} ops
                </Tag>
              )}
              {totalDeltaRows > 0 && (
                <Tag design="Information" hideStateIcon>
                  {totalDeltaRows} DB row change{totalDeltaRows === 1 ? '' : 's'} persisted
                </Tag>
              )}
              {rapEvents.length > 0 && (
                <Tag design="Positive" hideStateIcon>
                  {rapEvents.length} RAP event{rapEvents.length === 1 ? '' : 's'}
                </Tag>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
              {(
                [
                  ['body', 'Body'],
                  ['headers', `Headers (${headerEntries.length})`],
                  ['deltas', `DB Deltas (${totalDeltaRows})`],
                  ['events', `RAP Events (${rapEvents.length})`],
                  ...(lastServiceResult.console.entries.length > 0
                    ? [['console', `Console (${lastServiceResult.console.entries.length})`]]
                    : []),
                ] as Array<[ResponseSubTab, string]>
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={`services-subtab-btn ${respTab === id ? 'active' : ''}`}
                  onClick={() => setRespTab(id)}
                  data-testid={`resp-subtab-${id}`}
                >
                  {label}
                </button>
              ))}
              {respTab === 'body' && (
                <Button
                  design="Transparent"
                  icon="copy"
                  tooltip="Copy formatted response body"
                  onClick={() => void copyResponseBody()}
                />
              )}
            </div>
          </div>

          {lastServiceResult.runtimeError && (
            <div style={{ marginTop: 8 }}>
              <MessageStrip design="Negative" hideCloseButton>
                <b>{lastServiceResult.runtimeError.exceptionClass}</b> —{' '}
                {lastServiceResult.runtimeError.message}
              </MessageStrip>
            </div>
          )}

          {respTab === 'body' && (
            <pre className="services-response-pre" data-testid="service-response-body">
              {formattedBody}
            </pre>
          )}

          {respTab === 'headers' && (
            <table className="horizon-data-table" style={{ marginTop: 8, marginBottom: 0 }}>
              <thead>
                <tr>
                  <th>Header</th>
                  <th>Value</th>
                </tr>
              </thead>
              <tbody>
                {headerEntries.map(([k, v]) => (
                  <tr key={k}>
                    <td style={{ fontWeight: 600 }}>{k}</td>
                    <td>{v}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {respTab === 'deltas' && (
            <div style={{ marginTop: 8 }}>
              {deltas.length === 0 ? (
                <div style={{ fontSize: 12.5, color: 'var(--ide-muted)' }}>
                  No database rows were modified by this request.
                </div>
              ) : (
                deltas.map((d) => (
                  <div key={d.table} style={{ marginBottom: 10 }}>
                    <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 4 }}>
                      <code>{d.table}</code> — +{d.inserted.length} inserted, ~{d.updated.length}{' '}
                      updated, -{d.deleted.length} deleted
                    </div>
                    <pre className="services-response-pre" style={{ maxHeight: 200 }}>
                      {JSON.stringify(
                        {
                          ...(d.inserted.length ? { inserted: d.inserted } : {}),
                          ...(d.updated.length ? { updated: d.updated } : {}),
                          ...(d.deleted.length ? { deleted: d.deleted } : {}),
                        },
                        null,
                        2
                      )}
                    </pre>
                  </div>
                ))
              )}
            </div>
          )}

          {respTab === 'events' && (
            <div style={{ marginTop: 8 }} data-testid="service-response-rap-events">
              {rapEvents.length === 0 ? (
                <div style={{ fontSize: 12.5, color: 'var(--ide-muted)' }}>
                  No RAP business events (<code>RAISE ENTITY EVENT</code>) were committed during
                  this request.
                </div>
              ) : (
                rapEvents.map((ev, idx) => (
                  <div key={idx} style={{ marginBottom: 10 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                      <b>
                        {ev.entity}~{ev.event}
                      </b>
                      <Tag design={ev.committed ? 'Positive' : 'Critical'} hideStateIcon>
                        {ev.committed ? 'Committed' : 'Pending'}
                      </Tag>
                    </div>
                    <pre className="services-response-pre" style={{ maxHeight: 180 }}>
                      {JSON.stringify(ev.payloads, null, 2)}
                    </pre>
                  </div>
                ))
              )}
            </div>
          )}

          {respTab === 'console' && (
            <pre className="services-response-pre">
              {lastServiceResult.plainConsole || '(no console output)'}
            </pre>
          )}
        </div>
      )}

      {/* 5. Request History with Full Replay (headers, body, roles, user, date, timezone) */}
      {serviceHistory.length > 0 && (
        <div className="services-card">
          <div className="services-section-title" style={{ marginBottom: 6 }}>
            Recent Requests (1-Click Replay with Headers, Body, Roles &amp; User)
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {serviceHistory.slice(0, 10).map((h) => (
              <div key={h.id} className="services-history-entry">
                <button
                  type="button"
                  className="services-history-row"
                  onClick={() => {
                    const hdrRows: CustomHeaderRow[] = h.headers
                      ? Object.entries(h.headers).map(([key, value]) => ({ key, value }))
                      : [];
                    setTesterMode('tester');
                    setServiceRequestDraft({
                      kind: h.kind,
                      ...(h.kind === 'odata'
                        ? { selectedODataService: h.target }
                        : { selectedHttpHandler: h.target }),
                      method: h.method as 'GET' | 'POST' | 'PATCH' | 'DELETE',
                      path: h.path,
                      ...(h.body !== undefined ? { body: h.body } : {}),
                      ...(h.roles !== undefined ? { roles: h.roles } : {}),
                      ...(h.user !== undefined ? { user: h.user } : {}),
                      ...(h.date !== undefined ? { date: h.date } : {}),
                      ...(h.timezone !== undefined ? { timezone: h.timezone } : {}),
                      headers: hdrRows,
                    });
                  }}
                >
                  <span style={{ fontWeight: 700, minWidth: 46 }}>{h.method}</span>
                  <span
                    style={{
                      flex: 1,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      textAlign: 'left',
                    }}
                  >
                    {h.path}
                  </span>
                  {h.user && (
                    <span style={{ color: 'var(--ide-muted)', fontSize: 10.5 }}>{h.user}</span>
                  )}
                  <span style={{ color: h.status < 400 ? '#16a34a' : '#dc2626', fontWeight: 700 }}>
                    {h.status}
                  </span>
                  <span style={{ color: 'var(--ide-muted)', fontSize: 11 }}>{h.elapsedMs} ms</span>
                </button>
                <button
                  type="button"
                  className="services-subtab-btn"
                  title="Replay this exact request immediately"
                  onClick={() =>
                    void sendServiceRequest({
                      kind: h.kind,
                      target: h.target,
                      method: h.method as 'GET' | 'POST' | 'PATCH' | 'DELETE',
                      path: h.path,
                      body: h.body,
                      roles: h.roles,
                      headers: h.headers,
                      user: h.user,
                      date: h.date,
                      timezone: h.timezone,
                    })
                  }
                >
                  ▶
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
