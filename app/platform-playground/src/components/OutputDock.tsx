import { useMemo, useState } from 'react';
import { Button } from '@ui5/webcomponents-react/Button';
import { Option } from '@ui5/webcomponents-react/Option';
import { Select } from '@ui5/webcomponents-react/Select';
import { Tag } from '@ui5/webcomponents-react/Tag';
import { getStarterById } from '../data/starters';
import { usePlatformStore } from '../store/usePlatformStore';
import type { HttpMethod, OutputTab, PlatformDiagnostic } from '../types/platform';

const HTTP_METHODS: HttpMethod[] = ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'];

const QUICK_CLI_COMMANDS = [
  'btp list accounts/subaccount',
  'btp list accounts/entitlement',
  'cf apps',
  'cf services',
  'cf env bookshop-srv',
  'mbt build',
  'cf deploy mta_archives/bookshop-ai_1.0.0.mtar',
];

function statusTagDesign(status: number | string): 'Positive' | 'Critical' | 'Negative' | 'Information' {
  const num = typeof status === 'number' ? status : Number(status);
  if (num >= 200 && num < 300) return 'Positive';
  if (num >= 400 && num < 500) return 'Critical';
  if (num >= 500) return 'Negative';
  return 'Information';
}

function diagTagDesign(sev: string): 'Negative' | 'Critical' | 'Information' {
  if (sev === 'error') return 'Negative';
  if (sev === 'warning') return 'Critical';
  return 'Information';
}

function extractLineItemRows(json: unknown): Record<string, unknown>[] | null {
  if (!json) return null;
  if (Array.isArray(json) && json.length > 0 && typeof json[0] === 'object' && json[0] !== null) {
    return json as Record<string, unknown>[];
  }
  if (typeof json === 'object' && json !== null) {
    const val = (json as Record<string, unknown>).value;
    if (Array.isArray(val) && val.length > 0 && typeof val[0] === 'object' && val[0] !== null) {
      return val as Record<string, unknown>[];
    }
  }
  return null;
}

function LineItemPreview({ rows, title }: { rows: Record<string, unknown>[]; title: string }) {
  const columns = useMemo(() => {
    const set = new Set<string>();
    for (const r of rows) {
      for (const k of Object.keys(r)) {
        if (!k.startsWith('@odata')) set.add(k);
      }
    }
    return Array.from(set);
  }, [rows]);

  if (columns.length === 0) return null;

  return (
    <div style={{ marginBottom: 12 }}>
      <div className="ide-section-title">
        <span>{title}</span>
        <Tag design="Information" hideStateIcon>
          {rows.length} {rows.length === 1 ? 'row' : 'rows'}
        </Tag>
      </div>
      <div className="ide-table-wrap">
        <table className="ide-table">
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, idx) => (
              <tr key={idx}>
                {columns.map((c) => {
                  const v = row[c];
                  const text =
                    v === null || v === undefined
                      ? ''
                      : typeof v === 'object'
                      ? JSON.stringify(v)
                      : String(v);
                  return <td key={c}>{text}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function OutputDock() {
  const runtime = usePlatformStore((s) => s.runtime);
  const starterId = usePlatformStore((s) => s.starterId);
  const activeOutputTab = usePlatformStore((s) => s.activeOutputTab);
  const setActiveOutputTab = usePlatformStore((s) => s.setActiveOutputTab);

  const consoleLogs = usePlatformStore((s) => s.consoleLogs);
  const diagnostics = usePlatformStore((s) => s.diagnostics);
  const httpMethod = usePlatformStore((s) => s.httpMethod);
  const httpPath = usePlatformStore((s) => s.httpPath);
  const httpBody = usePlatformStore((s) => s.httpBody);
  const httpResponse = usePlatformStore((s) => s.httpResponse);
  const cdsCompile = usePlatformStore((s) => s.cdsCompile);
  const pythonTables = usePlatformStore((s) => s.pythonTables);
  const platformSim = usePlatformStore((s) => s.platformSim);
  const meshResult = usePlatformStore((s) => s.meshResult);
  const cliCommand = usePlatformStore((s) => s.cliCommand);
  const cliHistory = usePlatformStore((s) => s.cliHistory);
  const routeTracePath = usePlatformStore((s) => s.routeTracePath);
  const busyAction = usePlatformStore((s) => s.busyAction);

  const setHttpMethod = usePlatformStore((s) => s.setHttpMethod);
  const setHttpPath = usePlatformStore((s) => s.setHttpPath);
  const setHttpBody = usePlatformStore((s) => s.setHttpBody);
  const setCliCommand = usePlatformStore((s) => s.setCliCommand);
  const setRouteTracePath = usePlatformStore((s) => s.setRouteTracePath);
  const sendHttpRequest = usePlatformStore((s) => s.sendHttpRequest);
  const compileCds = usePlatformStore((s) => s.compileCds);
  const runCliCommand = usePlatformStore((s) => s.runCliCommand);
  const jumpToDiagnostic = usePlatformStore((s) => s.jumpToDiagnostic);

  const [cdsSubTab, setCdsSubTab] = useState<'hana' | 'sqlite' | 'edmx' | 'csn'>('hana');

  const starter = getStarterById(starterId);

  const tabs: Array<{ id: OutputTab; label: string; count?: number }> = [
    { id: 'console', label: 'Console & Diagnostics', count: diagnostics.length || undefined },
    ...(runtime === 'cap' || runtime === 'mesh'
      ? [
          { id: 'http' as OutputTab, label: 'OData / HTTP Explorer' },
          { id: 'cds' as OutputTab, label: 'CDS Compiler' },
        ]
      : []),
    ...(runtime === 'platform' || runtime === 'mesh'
      ? [{ id: 'cockpit' as OutputTab, label: 'Platform Cockpit & CLI' }]
      : []),
    ...(runtime === 'mesh'
      ? [{ id: 'mesh' as OutputTab, label: 'Platform Mesh Trace', count: meshResult?.trace?.hops?.length }]
      : []),
  ];

  // Ensure active tab is visible for current runtime
  const visibleActiveTab: OutputTab = tabs.some((t) => t.id === activeOutputTab)
    ? activeOutputTab
    : tabs[0].id;

  const lineItemRows = useMemo(
    () => extractLineItemRows(httpResponse?.json),
    [httpResponse?.json]
  );

  const onClickDiagnostic = (d: PlatformDiagnostic) => {
    if (d.file) {
      jumpToDiagnostic(d.file, d.line ?? 1, d.column ?? 1);
    }
  };

  return (
    <section className="ide-output-pane" aria-label="Runtime Output Inspector" data-testid="output-dock">
      <div className="ide-dock-tabs" role="tablist" aria-label="Output Views">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={visibleActiveTab === t.id}
            className={`ide-dock-tab${visibleActiveTab === t.id ? ' active' : ''}`}
            onClick={() => setActiveOutputTab(t.id)}
            data-testid={`dock-tab-${t.id}`}
          >
            <span>{t.label}</span>
            {t.count !== undefined && t.count > 0 && (
              <Tag design="Information" hideStateIcon>
                {t.count}
              </Tag>
            )}
          </button>
        ))}
      </div>

      <div className="ide-dock-body">
        {/* ─── TAB 1: Console & Diagnostics ─── */}
        {visibleActiveTab === 'console' && (
          <div>
            {diagnostics.length > 0 && (
              <div style={{ marginBottom: 12 }}>
                <div className="ide-section-title">
                  <span>Diagnostics ({diagnostics.length})</span>
                </div>
                {diagnostics.map((d, idx) => (
                  <div
                    key={`${d.code}-${idx}`}
                    className="ide-diag-row"
                    role="button"
                    tabIndex={0}
                    onClick={() => onClickDiagnostic(d)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') onClickDiagnostic(d);
                    }}
                  >
                    <div>
                      <Tag design={diagTagDesign(d.severity)} hideStateIcon>
                        {d.severity.toUpperCase()} {d.code}
                      </Tag>{' '}
                      <span>{d.message}</span>
                    </div>
                    {d.file && (
                      <span style={{ fontFamily: 'var(--ide-mono)', fontSize: 11.5, color: 'var(--ide-muted)' }}>
                        {d.file}:{d.line ?? 1}:{d.column ?? 1}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}

            <div className="ide-section-title">
              <span>Console Output ({consoleLogs.length})</span>
            </div>
            {consoleLogs.length === 0 ? (
              <div style={{ color: 'var(--ide-muted)', fontSize: 12.5 }}>
                Press <strong>Run (F9)</strong> to execute the active runtime.
              </div>
            ) : (
              <div className="ide-console-list" data-testid="console-output">
                {consoleLogs.map((entry, idx) => (
                  <div key={idx} className={`ide-console-row level-${entry.level}`}>
                    <Tag
                      design={
                        entry.level === 'error'
                          ? 'Negative'
                          : entry.level === 'warn'
                          ? 'Critical'
                          : entry.level === 'info'
                          ? 'Information'
                          : 'Neutral'
                      }
                      hideStateIcon
                    >
                      {entry.level.toUpperCase()}
                    </Tag>
                    <span>{entry.text}</span>
                  </div>
                ))}
              </div>
            )}

            {pythonTables.length > 0 && (
              <div style={{ marginTop: 14 }}>
                {pythonTables.map((tbl) => (
                  <LineItemPreview key={tbl.name} title={tbl.name} rows={tbl.rows} />
                ))}
              </div>
            )}
          </div>
        )}

        {/* ─── TAB 2: OData / HTTP Explorer ─── */}
        {visibleActiveTab === 'http' && (
          <div>
            {starter?.quickEndpoints && starter.quickEndpoints.length > 0 && (
              <div className="ide-chip-row">
                {starter.quickEndpoints.map((ep) => (
                  <button
                    key={`${ep.method}-${ep.path}-${ep.label}`}
                    type="button"
                    className="ide-chip"
                    onClick={() =>
                      void sendHttpRequest({
                        method: ep.method,
                        path: ep.path,
                        body: ep.body ?? httpBody,
                      })
                    }
                  >
                    {ep.label}
                  </button>
                ))}
              </div>
            )}

            <div className="ide-http-bar">
              <Select
                accessibleName="HTTP Method"
                style={{ width: 108 }}
                onChange={(e) => {
                  const m = e.detail.selectedOption?.getAttribute('data-method') as HttpMethod | null;
                  if (m) setHttpMethod(m);
                }}
              >
                {HTTP_METHODS.map((m) => (
                  <Option key={m} data-method={m} selected={m === httpMethod}>
                    {m}
                  </Option>
                ))}
              </Select>
              <input
                className="ide-http-input"
                type="text"
                aria-label="OData Request Path"
                value={httpPath}
                onChange={(e) => setHttpPath(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void sendHttpRequest();
                }}
                data-testid="input-http-path"
              />
              <Button
                design="Emphasized"
                disabled={busyAction !== null}
                onClick={() => void sendHttpRequest()}
                data-testid="btn-send-http"
              >
                Send
              </Button>
            </div>

            {httpMethod !== 'GET' && httpMethod !== 'DELETE' && (
              <textarea
                className="ide-http-textarea"
                aria-label="JSON Request Body"
                value={httpBody}
                onChange={(e) => setHttpBody(e.target.value)}
                placeholder='{"book": 201, "quantity": 2}'
                data-testid="input-http-body"
              />
            )}

            {httpResponse ? (
              <div>
                <div className="ide-section-title">
                  <span>HTTP Response</span>
                  <Tag design={statusTagDesign(httpResponse.status)} hideStateIcon data-testid="http-status-tag">
                    HTTP {httpResponse.status}
                  </Tag>
                </div>

                {lineItemRows && (
                  <LineItemPreview title="@UI.LineItem Table Preview" rows={lineItemRows} />
                )}

                <div className="ide-section-title">
                  <span>Response Body</span>
                </div>
                <pre className="ide-pre" data-testid="http-response-body">
                  {httpResponse.json !== undefined
                    ? JSON.stringify(httpResponse.json, null, 2)
                    : httpResponse.body}
                </pre>
              </div>
            ) : (
              <div style={{ color: 'var(--ide-muted)', fontSize: 12.5 }}>
                Click <strong>Send</strong> or press <strong>F9</strong> to invoke the CAP OData V4 service.
              </div>
            )}
          </div>
        )}

        {/* ─── TAB 3: CDS Compiler ─── */}
        {visibleActiveTab === 'cds' && (
          <div>
            <div className="ide-http-bar" style={{ justifyContent: 'space-between' }}>
              <div className="ide-chip-row" style={{ marginBottom: 0 }}>
                {(
                  [
                    ['hana', 'SAP HANA Cloud DDL'],
                    ['sqlite', 'SQLite DDL'],
                    ['edmx', 'OData V4 $metadata (EDMX)'],
                    ['csn', 'CSN JSON'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className="ide-chip"
                    style={
                      cdsSubTab === id
                        ? { borderColor: 'var(--ide-brand)', color: 'var(--ide-brand)', fontWeight: 700 }
                        : undefined
                    }
                    onClick={() => setCdsSubTab(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <Button design="Default" disabled={busyAction !== null} onClick={() => void compileCds()}>
                Compile CDS
              </Button>
            </div>

            {cdsCompile ? (
              <pre className="ide-pre" data-testid="cds-compiler-output">
                {cdsSubTab === 'hana'
                  ? cdsCompile.ddl?.hana || '-- No SAP HANA Cloud DDL generated --'
                  : cdsSubTab === 'sqlite'
                  ? cdsCompile.ddl?.sqlite || '-- No SQLite DDL generated --'
                  : cdsSubTab === 'edmx'
                  ? cdsCompile.edmx || '<!-- No EDMX generated -->'
                  : JSON.stringify(cdsCompile.csn ?? {}, null, 2)}
              </pre>
            ) : (
              <div style={{ color: 'var(--ide-muted)', fontSize: 12.5 }}>
                Click <strong>Compile CDS</strong> to inspect SAP HANA Cloud DDL, SQLite DDL, EDMX, and CSN output.
              </div>
            )}
          </div>
        )}

        {/* ─── TAB 4: Platform Cockpit & CLI ─── */}
        {visibleActiveTab === 'cockpit' && (
          <div>
            {/* Interactive btp / cf CLI */}
            <div className="ide-section-card">
              <div className="ide-section-title">
                <span>Interactive CLI (btp / cf / mbt)</span>
              </div>
              <div className="ide-http-bar">
                <input
                  className="ide-http-input"
                  type="text"
                  aria-label="Platform CLI Command"
                  value={cliCommand}
                  onChange={(e) => setCliCommand(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void runCliCommand();
                  }}
                  placeholder="btp list accounts/subaccount"
                  data-testid="input-cli-cmd"
                />
                <Button
                  design="Emphasized"
                  disabled={busyAction !== null}
                  onClick={() => void runCliCommand()}
                  data-testid="btn-run-cli"
                >
                  Run CLI
                </Button>
              </div>
              <div className="ide-chip-row" style={{ marginBottom: cliHistory.length ? 8 : 0 }}>
                {QUICK_CLI_COMMANDS.map((cmd) => (
                  <button
                    key={cmd}
                    type="button"
                    className="ide-chip"
                    onClick={() => {
                      setCliCommand(cmd);
                      void runCliCommand(cmd);
                    }}
                  >
                    $ {cmd}
                  </button>
                ))}
              </div>
              {cliHistory.length > 0 && (
                <div style={{ fontSize: 11.5, color: 'var(--ide-muted)', fontFamily: 'var(--ide-mono)' }}>
                  History: {cliHistory.slice(-4).join('  |  ')}
                </div>
              )}
            </div>

            {platformSim ? (
              <>
                {/* Global Account -> Subaccount -> Cloud Foundry / Kyma Topology */}
                <div className="ide-section-card">
                  <div className="ide-section-title">
                    <span>SAP Business AI Platform Topology</span>
                    <Tag design="Positive" hideStateIcon>
                      {platformSim.topology?.globalAccount?.commercialModel || 'Active'}
                    </Tag>
                  </div>
                  <div className="ide-topo-node">
                    <strong>Global Account:</strong>{' '}
                    {platformSim.topology?.globalAccount?.name || 'SAP Business AI Global Account'}
                    <div className="ide-topo-children">
                      {(platformSim.topology?.subaccounts ?? []).map((sub, i) => (
                        <div key={sub.id ?? i} className="ide-topo-node">
                          <div>
                            <strong>Subaccount:</strong> {sub.name}{' '}
                            {sub.region && (
                              <Tag design="Information" hideStateIcon>
                                {sub.region}
                              </Tag>
                            )}
                          </div>
                          <div className="ide-topo-children">
                            {(sub.environments ?? []).map((env, j) => (
                              <div key={j} className="ide-topo-node">
                                <strong>{env.name}</strong>{' '}
                                {env.org && <span style={{ color: 'var(--ide-muted)' }}>({env.org})</span>}
                                {(env.spaces ?? []).map((sp, k) => (
                                  <div key={k} style={{ marginTop: 6, fontSize: 12 }}>
                                    <div>
                                      Space <code>{sp.name}</code> —{' '}
                                      {(sp.apps ?? []).length} apps, {(sp.services ?? []).length} services
                                    </div>
                                    <div className="ide-chip-row" style={{ marginTop: 4, marginBottom: 0 }}>
                                      {(sp.apps ?? []).map((a) => (
                                        <Tag key={a.name} design="Positive" hideStateIcon>
                                          {a.name} ({a.state || 'STARTED'})
                                        </Tag>
                                      ))}
                                      {(sp.services ?? []).map((sv) => (
                                        <Tag key={sv.name} design="Neutral" hideStateIcon>
                                          {sv.name}: {sv.label}/{sv.plan}
                                        </Tag>
                                      ))}
                                    </div>
                                  </div>
                                ))}
                                {env.namespaces && env.namespaces.length > 0 && (
                                  <div style={{ marginTop: 4, fontSize: 12, color: 'var(--ide-muted)' }}>
                                    Namespaces: {env.namespaces.join(', ')}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                {/* MTA Dependency Graph */}
                {platformSim.mtaGraph && (
                  <div className="ide-section-card">
                    <div className="ide-section-title">
                      <span>
                        mta.yaml Dependency Graph ({platformSim.mtaGraph.id}@{platformSim.mtaGraph.version})
                      </span>
                    </div>
                    <div className="ide-mta-grid">
                      {platformSim.mtaGraph.nodes.map((node) => (
                        <div key={node.id} className={`ide-mta-node kind-${node.kind}`}>
                          <div style={{ fontWeight: 700, fontFamily: 'var(--ide-mono)' }}>{node.id}</div>
                          <div style={{ color: 'var(--ide-muted)', fontSize: 11, marginTop: 2 }}>
                            {node.kind.toUpperCase()} · {node.type || 'service'}
                          </div>
                        </div>
                      ))}
                    </div>
                    {platformSim.mtaGraph.deployOrder?.length > 0 && (
                      <div style={{ fontSize: 12, fontFamily: 'var(--ide-mono)' }}>
                        <strong>Deploy order:</strong> {platformSim.mtaGraph.deployOrder.join(' → ')}
                      </div>
                    )}
                  </div>
                )}

                {/* AppRouter Route Debugger & JWT Claims */}
                <div className="ide-section-card">
                  <div className="ide-section-title">
                    <span>Application Router Debugger &amp; OAuth 2.0 JWT Claims</span>
                    {platformSim.routeTrace && (
                      <Tag
                        design={platformSim.routeTrace.allowed === false ? 'Negative' : 'Positive'}
                        hideStateIcon
                      >
                        {platformSim.routeTrace.allowed === false ? 'BLOCKED' : 'ALLOWED'}
                      </Tag>
                    )}
                  </div>
                  <div className="ide-http-bar">
                    <input
                      className="ide-http-input"
                      type="text"
                      aria-label="Route Trace Path"
                      value={routeTracePath}
                      onChange={(e) => setRouteTracePath(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void runCliCommand();
                      }}
                    />
                    <Button design="Default" onClick={() => void runCliCommand()}>
                      Trace Route
                    </Button>
                  </div>
                  {platformSim.routeTrace?.reason && (
                    <div style={{ fontSize: 12, marginBottom: 8 }}>{platformSim.routeTrace.reason}</div>
                  )}
                  {platformSim.jwt && (
                    <pre className="ide-pre" style={{ maxHeight: 170 }}>
                      {JSON.stringify(platformSim.jwt, null, 2)}
                    </pre>
                  )}
                </div>

                {/* Live VCAP_SERVICES */}
                <div className="ide-section-card">
                  <div className="ide-section-title">
                    <span>Bound VCAP_SERVICES</span>
                  </div>
                  <pre className="ide-pre" style={{ maxHeight: 210 }}>
                    {JSON.stringify(platformSim.vcapServices ?? {}, null, 2)}
                  </pre>
                </div>
              </>
            ) : (
              <div style={{ color: 'var(--ide-muted)', fontSize: 12.5 }}>
                Click <strong>Run (F9)</strong> or run a CLI command to inspect the simulated SAP Business AI Platform cockpit.
              </div>
            )}
          </div>
        )}

        {/* ─── TAB 5: Platform Mesh Trace ─── */}
        {visibleActiveTab === 'mesh' && (
          <div>
            <div className="ide-http-bar">
              <Select
                accessibleName="Mesh HTTP Method"
                style={{ width: 108 }}
                onChange={(e) => {
                  const m = e.detail.selectedOption?.getAttribute('data-method') as HttpMethod | null;
                  if (m) setHttpMethod(m);
                }}
              >
                {HTTP_METHODS.map((m) => (
                  <Option key={m} data-method={m} selected={m === httpMethod}>
                    {m}
                  </Option>
                ))}
              </Select>
              <input
                className="ide-http-input"
                type="text"
                aria-label="Mesh Request Path"
                value={httpPath}
                onChange={(e) => setHttpPath(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void sendHttpRequest();
                }}
              />
              <Button
                design="Emphasized"
                disabled={busyAction !== null}
                onClick={() => void sendHttpRequest()}
                data-testid="btn-trace-mesh"
              >
                Trace Mesh
              </Button>
            </div>

            {meshResult ? (
              <>
                <div className="ide-section-title">
                  <span>End-to-End Virtual Platform Mesh Flow</span>
                  <Tag design={statusTagDesign(meshResult.response?.status ?? 200)} hideStateIcon>
                    HTTP {meshResult.response?.status ?? 200} · {meshResult.trace?.hops?.length ?? 0} hops
                  </Tag>
                </div>

                <div className="ide-mesh-flow" data-testid="mesh-hop-flow">
                  {(meshResult.trace?.hops ?? []).map((hop, idx, arr) => (
                    <div key={hop.seq ?? idx}>
                      <div className="ide-mesh-hop">
                        <div className="ide-mesh-hop-head">
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span className="ide-mesh-seq">{hop.seq}</span>
                            <strong>{hop.component}</strong>
                            <Tag design="Information" hideStateIcon>
                              {hop.runtime}
                            </Tag>
                          </div>
                          <Tag design={statusTagDesign(hop.status)} hideStateIcon>
                            {String(hop.status)}
                          </Tag>
                        </div>
                        <div style={{ fontSize: 12, fontFamily: 'var(--ide-mono)', color: 'var(--ide-muted)' }}>
                          {hop.action} → {hop.target}
                        </div>
                        <div style={{ fontSize: 12.5, marginTop: 4 }}>{hop.detail}</div>
                        {hop.metadata && Object.keys(hop.metadata).length > 0 && (
                          <div style={{ marginTop: 4, fontSize: 11, fontFamily: 'var(--ide-mono)', color: 'var(--ide-muted)' }}>
                            {Object.entries(hop.metadata)
                              .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
                              .join(' · ')}
                          </div>
                        )}
                      </div>
                      {idx < arr.length - 1 && <div className="ide-mesh-arrow">↓</div>}
                    </div>
                  ))}
                </div>

                {meshResult.response && (
                  <div style={{ marginTop: 14 }}>
                    <div className="ide-section-title">
                      <span>Final Mesh Response</span>
                    </div>
                    <pre className="ide-pre">
                      {meshResult.response.json !== undefined
                        ? JSON.stringify(meshResult.response.json, null, 2)
                        : meshResult.response.body}
                    </pre>
                  </div>
                )}
              </>
            ) : (
              <div style={{ color: 'var(--ide-muted)', fontSize: 12.5 }}>
                Click <strong>Trace Mesh</strong> or press <strong>F9</strong> to execute a multi-hop request across AppRouter, OAuth 2.0 service on SAP platform, Destination Service, CAP OData V4, and Python AI.
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
