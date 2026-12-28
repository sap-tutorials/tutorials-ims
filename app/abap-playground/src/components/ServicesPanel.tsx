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
import type { ServiceEntityInfo } from '../types/playground';
import { computeFilesSignature, usePlaygroundStore } from '../store/usePlaygroundStore';

type ResponseSubTab = 'body' | 'headers' | 'deltas' | 'console';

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
  const lastServiceResult = usePlaygroundStore((s) => s.lastServiceResult);
  const lastServiceElapsedMs = usePlaygroundStore((s) => s.lastServiceElapsedMs);
  const serviceHistory = usePlaygroundStore((s) => s.serviceHistory);

  const publishServices = usePlaygroundStore((s) => s.publishServices);
  const unpublishServices = usePlaygroundStore((s) => s.unpublishServices);
  const sendServiceRequest = usePlaygroundStore((s) => s.sendServiceRequest);
  const resetSandboxDb = usePlaygroundStore((s) => s.resetSandboxDb);
  const setServiceRequestDraft = usePlaygroundStore((s) => s.setServiceRequestDraft);
  const runDataPreview = usePlaygroundStore((s) => s.runDataPreview);
  const openFioriPreview = usePlaygroundStore((s) => s.openFioriPreview);
  const loadStarter = usePlaygroundStore((s) => s.loadStarter);
  const setToastMessage = usePlaygroundStore((s) => s.setToastMessage);

  const [respTab, setRespTab] = useState<ResponseSubTab>('body');

  const currentSig = useMemo(() => computeFilesSignature(files), [files]);
  const isPublished = publishedProgramId !== null;
  const isStale = isPublished && publishedFilesSignature !== currentSig;
  const hasAnyService = publishedServices.length > 0 || publishedHttpHandlers.length > 0;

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
              <div key={srv.name} className="service-binding-box" data-testid={`odata-service-${srv.name}`}>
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
                    <div style={{ fontFamily: 'var(--ide-mono)', fontSize: 11.5, color: 'var(--ide-muted)' }}>
                      Service URL: {srv.basePath}/
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <Button
                      design="Transparent"
                      onClick={() =>
                        void sendServiceRequest({
                          kind: 'odata',
                          target: srv.name,
                          method: 'GET',
                          path: `${srv.basePath}/`,
                        })
                      }
                      data-testid={`btn-srv-doc-${srv.name}`}
                    >
                      Service Doc
                    </Button>
                    <Button
                      design="Transparent"
                      onClick={() =>
                        void sendServiceRequest({
                          kind: 'odata',
                          target: srv.name,
                          method: 'GET',
                          path: `${srv.basePath}/$metadata`,
                        })
                      }
                      data-testid={`btn-srv-metadata-${srv.name}`}
                    >
                      $metadata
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
                              onClick={() =>
                                void sendServiceRequest({
                                  kind: 'odata',
                                  target: srv.name,
                                  method: 'GET',
                                  path: `${srv.basePath}/${ent.alias}?$count=true`,
                                })
                              }
                              data-testid={`btn-odata-get-${ent.alias}`}
                            >
                              GET
                            </Button>
                            {ent.hasBdef && (
                              <Button
                                design="Transparent"
                                onClick={() =>
                                  setServiceRequestDraft({
                                    kind: 'odata',
                                    selectedODataService: srv.name,
                                    method: 'POST',
                                    path: `${srv.basePath}/${ent.alias}`,
                                    body: buildSamplePostBody(ent),
                                  })
                                }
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
                                  onClick={() =>
                                    setServiceRequestDraft({
                                      kind: 'odata',
                                      selectedODataService: srv.name,
                                      method: 'POST',
                                      path: `${srv.basePath}/${ent.alias}('${firstKey}')/${act}`,
                                      body: '{}',
                                    })
                                  }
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
              <div key={cls} className="service-binding-box" data-testid={`http-handler-${cls}`}>
                <div className="service-binding-row">
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 13 }}>
                      ICM HTTP Handler · <code>{cls}</code>
                    </div>
                    <div style={{ fontFamily: 'var(--ide-mono)', fontSize: 11.5, color: 'var(--ide-muted)' }}>
                      Interface: IF_HTTP_SERVICE_EXTENSION · Endpoint: /http/{cls.toLowerCase()}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <Button
                      design="Default"
                      onClick={() =>
                        void sendServiceRequest({
                          kind: 'http',
                          target: cls,
                          method: 'GET',
                          path: '/flights',
                        })
                      }
                      data-testid={`btn-http-get-${cls}`}
                    >
                      GET /flights
                    </Button>
                    <Button
                      design="Transparent"
                      onClick={() =>
                        void sendServiceRequest({
                          kind: 'http',
                          target: cls,
                          method: 'GET',
                          path: '/flights?carrier=LH',
                        })
                      }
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

      {/* 2. Interactive HTTP / OData Request Tester */}
      {isPublished && hasAnyService && (
        <div className="services-card">
          <div className="services-section-title" style={{ marginBottom: 8 }}>
            HTTP / OData Request Tester
          </div>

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
              placeholder="/odata/v4/ZUI_Travel_O4/Travel?$filter=CurrencyCode eq 'EUR'&$count=true"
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

          <div className="services-tester-meta">
            <label style={{ fontSize: 11.5, color: 'var(--ide-muted)', whiteSpace: 'nowrap' }}>
              DCL Roles (<code>X-Roles</code>):
            </label>
            <Input
              accessibleName="DCL Authorization Roles"
              value={serviceRoles}
              onInput={(e) => setServiceRequestDraft({ roles: e.target.value })}
              placeholder="*  or  ZAGENCY:AGENCY=070001  (leave empty to test restricted DCL)"
              style={{ flex: 1, fontFamily: 'var(--ide-mono)' }}
              data-testid="input-service-roles"
            />
          </div>

          {(serviceMethod === 'POST' || serviceMethod === 'PATCH') && (
            <div style={{ marginTop: 8 }}>
              <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ide-muted)', marginBottom: 4 }}>
                JSON Request Body
              </div>
              <textarea
                className="services-json-textarea"
                rows={7}
                value={serviceBody}
                onChange={(e) => setServiceRequestDraft({ body: e.target.value })}
                spellCheck={false}
                data-testid="textarea-service-body"
              />
            </div>
          )}
        </div>
      )}

      {/* 3. Response Inspector */}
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
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              {(
                [
                  ['body', 'Body'],
                  ['headers', `Headers (${headerEntries.length})`],
                  ['deltas', `DB Deltas (${totalDeltaRows})`],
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

          {respTab === 'console' && (
            <pre className="services-response-pre">
              {lastServiceResult.plainConsole || '(no console output)'}
            </pre>
          )}
        </div>
      )}

      {/* 4. Compact Request History */}
      {serviceHistory.length > 0 && (
        <div className="services-card">
          <div className="services-section-title" style={{ marginBottom: 6 }}>
            Recent Requests
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {serviceHistory.slice(0, 8).map((h) => (
              <button
                key={h.id}
                type="button"
                className="services-history-row"
                onClick={() =>
                  setServiceRequestDraft({
                    kind: h.kind,
                    ...(h.kind === 'odata'
                      ? { selectedODataService: h.target }
                      : { selectedHttpHandler: h.target }),
                    method: h.method as 'GET' | 'POST' | 'PATCH' | 'DELETE',
                    path: h.path,
                  })
                }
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
                <span style={{ color: h.status < 400 ? '#16a34a' : '#dc2626', fontWeight: 700 }}>
                  {h.status}
                </span>
                <span style={{ color: 'var(--ide-muted)', fontSize: 11 }}>{h.elapsedMs} ms</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
