import { type ChangeEvent, useMemo, useRef, useState } from 'react';
import { Button } from '@ui5/webcomponents-react/Button';
import { Option } from '@ui5/webcomponents-react/Option';
import { Select } from '@ui5/webcomponents-react/Select';
import { Tag } from '@ui5/webcomponents-react/Tag';
import { getStarterById } from '../data/starters';
import { usePlatformStore } from '../store/usePlatformStore';
import type { HttpMethod, MeshHop, OutputTab, PlatformDiagnostic } from '../types/platform';
import { TerminalEmulator } from './TerminalEmulator';
import { Ui5LivePreview } from './Ui5LivePreview';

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
  const low = String(status).toLowerCase();
  if (low === 'ok' || low === 'matched' || low === 'delivered' || low === 'success') return 'Positive';
  if (low === 'error' || low === 'failed') return 'Negative';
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

function extractTraceHops(trace: unknown): MeshHop[] {
  if (!trace) return [];
  if (Array.isArray(trace)) return trace as MeshHop[];
  if (typeof trace === 'object' && trace !== null && Array.isArray((trace as { hops?: unknown[] }).hops)) {
    return (trace as { hops: MeshHop[] }).hops;
  }
  return [];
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
  const files = usePlatformStore((s) => s.files);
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
  const capTestResult = usePlatformStore((s) => s.capTestResult);
  const mcpGatewayResult = usePlatformStore((s) => s.mcpGatewayResult);
  const eventPipelineResult = usePlatformStore((s) => s.eventPipelineResult);

  const terminalMode = usePlatformStore((s) => s.terminalMode);
  const terminalPrompt = usePlatformStore((s) => s.terminalPrompt);
  const terminalHistory = usePlatformStore((s) => s.terminalHistory);
  const terminalTranscript = usePlatformStore((s) => s.terminalTranscript);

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
  const setTerminalMode = usePlatformStore((s) => s.setTerminalMode);
  const executeTerminalCommand = usePlatformStore((s) => s.executeTerminalCommand);
  const completeTerminalCommand = usePlatformStore((s) => s.completeTerminalCommand);
  const clearTerminal = usePlatformStore((s) => s.clearTerminal);
  const resetTerminalSession = usePlatformStore((s) => s.resetTerminalSession);
  const runCapTests = usePlatformStore((s) => s.runCapTests);
  const importExternalEdmxOrOpenApi = usePlatformStore((s) => s.importExternalEdmxOrOpenApi);
  const runMcpGatewayList = usePlatformStore((s) => s.runMcpGatewayList);
  const runMcpGatewayCall = usePlatformStore((s) => s.runMcpGatewayCall);
  const runEventMeshPipeline = usePlatformStore((s) => s.runEventMeshPipeline);
  const runPreviewODataRequest = usePlatformStore((s) => s.runPreviewODataRequest);

  const [cdsSubTab, setCdsSubTab] = useState<'hana' | 'sqlite' | 'edmx' | 'csn'>('hana');
  const [mcpToolName, setMcpToolName] = useState('approveOrder');
  const [mcpArgsText, setMcpArgsText] = useState('{\n  "orderId": "SO-9001"\n}');
  const [mcpJsonError, setMcpJsonError] = useState<string | null>(null);

  const [eventTopic, setEventTopic] = useState('sap/s4/salesorder/created/v1');
  const [eventType, setEventType] = useState('sap.s4.beh.salesorder.v1.SalesOrder.Created.v1');
  const [eventPayloadText, setEventPayloadText] = useState(
    '{\n  "orderId": "SO-9042",\n  "customer": "ACME Manufacturing GmbH",\n  "amount": 24800,\n  "currency": "EUR"\n}'
  );
  const [eventQueryAfter, setEventQueryAfter] = useState('Recent sales order for ACME Manufacturing');
  const [eventJsonError, setEventJsonError] = useState<string | null>(null);

  const externalImportInputRef = useRef<HTMLInputElement | null>(null);

  const starter = getStarterById(starterId);

  const tabs: Array<{ id: OutputTab; label: string; count?: number }> = [
    { id: 'console', label: 'Console & Diagnostics', count: diagnostics.length || undefined },
    ...(runtime === 'cap' || runtime === 'mesh'
      ? [
          { id: 'http' as OutputTab, label: 'OData / HTTP Explorer' },
          { id: 'ui5' as OutputTab, label: 'Live UI5 / Fiori' },
          { id: 'cds' as OutputTab, label: 'CDS Compiler' },
        ]
      : []),
    ...(runtime === 'cap'
      ? [
          {
            id: 'tests' as OutputTab,
            label: 'CAP Tests',
            count: capTestResult ? capTestResult.total : undefined,
          },
        ]
      : []),
    ...(runtime === 'platform' || runtime === 'cap' || runtime === 'mesh'
      ? [{ id: 'terminal' as OutputTab, label: 'Terminal / REPL' }]
      : []),
    ...(runtime === 'platform' || runtime === 'mesh'
      ? [{ id: 'cockpit' as OutputTab, label: 'Platform Cockpit & CLI' }]
      : []),
    ...(runtime === 'mesh'
      ? [{ id: 'mesh' as OutputTab, label: 'Platform Mesh Trace', count: meshResult?.trace?.hops?.length }]
      : []),
    ...(runtime === 'mesh' || runtime === 'platform'
      ? [{ id: 'events' as OutputTab, label: 'MCP & Event Mesh' }]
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

  const csnRecord = useMemo(
    () =>
      cdsCompile?.csn && typeof cdsCompile.csn === 'object' && !Array.isArray(cdsCompile.csn)
        ? (cdsCompile.csn as Record<string, unknown>)
        : null,
    [cdsCompile?.csn]
  );

  const onClickDiagnostic = (d: PlatformDiagnostic) => {
    if (d.file) {
      jumpToDiagnostic(d.file, d.line ?? 1, d.column ?? 1);
    }
  };

  const handleExternalImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const text = await file.text();
    await importExternalEdmxOrOpenApi(file.name, text);
  };

  const handleInvokeMcpTool = () => {
    setMcpJsonError(null);
    let parsed: Record<string, unknown> = {};
    if (mcpArgsText.trim()) {
      try {
        const raw = JSON.parse(mcpArgsText);
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          parsed = raw as Record<string, unknown>;
        } else {
          setMcpJsonError('Tool arguments must be a JSON object.');
          return;
        }
      } catch (err) {
        setMcpJsonError(err instanceof Error ? err.message : 'Invalid JSON arguments');
        return;
      }
    }
    void runMcpGatewayCall(mcpToolName.trim(), parsed);
  };

  const handlePublishCloudEvent = () => {
    setEventJsonError(null);
    let parsed: unknown = {};
    if (eventPayloadText.trim()) {
      try {
        parsed = JSON.parse(eventPayloadText);
      } catch (err) {
        setEventJsonError(err instanceof Error ? err.message : 'Invalid CloudEvent JSON payload');
        return;
      }
    }
    void runEventMeshPipeline(
      eventTopic.trim(),
      eventType.trim(),
      parsed,
      eventQueryAfter.trim() || undefined
    );
  };

  const isFullHeightEmulatorTab =
    visibleActiveTab === 'terminal' || visibleActiveTab === 'ui5';

  const mcpTraceHops = useMemo(
    () => extractTraceHops(mcpGatewayResult?.trace),
    [mcpGatewayResult?.trace]
  );

  const eventTraceHops = useMemo(
    () => extractTraceHops(eventPipelineResult?.trace),
    [eventPipelineResult?.trace]
  );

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

      <div className={`ide-dock-body${isFullHeightEmulatorTab ? ' ide-dock-body-flex' : ''}`}>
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

        {/* ─── TAB 3: Live UI5 / Fiori Elements Preview ─── */}
        {visibleActiveTab === 'ui5' && (
          <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
            <Ui5LivePreview
              files={files}
              entities={cdsCompile?.entities ?? []}
              csn={csnRecord}
              onODataRequest={runPreviewODataRequest}
            />
          </div>
        )}

        {/* ─── TAB 4: CDS Compiler ─── */}
        {visibleActiveTab === 'cds' && (
          <div>
            <input
              ref={externalImportInputRef}
              type="file"
              accept=".xml,.edmx,.json,.yaml,.yml"
              style={{ display: 'none' }}
              onChange={(e) => void handleExternalImportFile(e)}
              data-testid="input-import-external"
            />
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
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Button
                  design="Transparent"
                  disabled={busyAction !== null}
                  onClick={() => externalImportInputRef.current?.click()}
                  tooltip="Import external EDMX ($metadata) or OpenAPI spec into srv/external/*.cds"
                  data-testid="btn-import-external"
                >
                  Import EDMX / OpenAPI
                </Button>
                <Button design="Default" disabled={busyAction !== null} onClick={() => void compileCds()}>
                  Compile CDS
                </Button>
              </div>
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

        {/* ─── TAB 5: CAP Tests (cds.test()) ─── */}
        {visibleActiveTab === 'tests' && (
          <div data-testid="cap-tests-pane">
            <div className="ide-http-bar" style={{ justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <strong style={{ fontSize: 13 }}>CAP Test Suite (cds.test)</strong>
                {capTestResult && (
                  <>
                    <Tag design={capTestResult.ok ? 'Positive' : 'Negative'} hideStateIcon data-testid="cap-tests-summary-tag">
                      {capTestResult.passed}/{capTestResult.total} Passed
                    </Tag>
                    {capTestResult.failed > 0 && (
                      <Tag design="Negative" hideStateIcon>
                        {capTestResult.failed} Failed
                      </Tag>
                    )}
                    <Tag design="Neutral" hideStateIcon>
                      {capTestResult.fuelUsed.toLocaleString()} fuel
                    </Tag>
                  </>
                )}
              </div>
              <Button
                design="Emphasized"
                disabled={busyAction !== null}
                onClick={() => void runCapTests()}
                data-testid="btn-dock-run-tests"
              >
                Run cds.test()
              </Button>
            </div>

            {capTestResult ? (
              <div>
                <div className="ide-test-list">
                  {capTestResult.cases.map((tc, idx) => (
                    <div
                      key={`${tc.name}-${idx}`}
                      className={`ide-test-case ${tc.ok ? 'pass' : 'fail'}`}
                      data-testid={`cap-test-case-${idx}`}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <Tag design={tc.ok ? 'Positive' : 'Negative'} hideStateIcon>
                            {tc.ok ? 'PASS' : 'FAIL'}
                          </Tag>
                          <span style={{ fontWeight: 600, fontSize: 12.5 }}>{tc.name}</span>
                        </div>
                        <span style={{ fontFamily: 'var(--ide-mono)', fontSize: 11, color: 'var(--ide-muted)' }}>
                          {tc.durationMs.toFixed(1)} ms
                        </span>
                      </div>
                      {tc.message && (
                        <div
                          style={{
                            marginTop: 6,
                            fontFamily: 'var(--ide-mono)',
                            fontSize: 11.5,
                            color: tc.ok ? 'var(--ide-muted)' : 'var(--ide-negative)',
                            whiteSpace: 'pre-wrap',
                          }}
                        >
                          {tc.message}
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                {capTestResult.console && capTestResult.console.length > 0 && (
                  <div style={{ marginTop: 12 }}>
                    <div className="ide-section-title">
                      <span>Test Console Output</span>
                    </div>
                    <div className="ide-console-list">
                      {capTestResult.console.map((entry, idx) => (
                        <div key={idx} className={`ide-console-row level-${entry.level}`}>
                          <Tag design="Neutral" hideStateIcon>
                            {entry.level.toUpperCase()}
                          </Tag>
                          <span>{entry.text}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div style={{ color: 'var(--ide-muted)', fontSize: 12.5 }}>
                Click <strong>Run cds.test()</strong> to execute <code>*.test.js</code> CAP test suites against your CDS services.
              </div>
            )}
          </div>
        )}

        {/* ─── TAB 6: Interactive Terminal / CAP REPL ─── */}
        {visibleActiveTab === 'terminal' && (
          <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div className="ide-terminal-mode-bar">
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span className="ide-inline-label">Shell Mode:</span>
                <button
                  type="button"
                  className={`ide-chip${terminalMode === 'platform' ? ' active' : ''}`}
                  onClick={() => setTerminalMode('platform')}
                  data-testid="terminal-mode-platform"
                >
                  Platform CLI (btp / cf / kubectl / aem / jq)
                </button>
                <button
                  type="button"
                  className={`ide-chip${terminalMode === 'cap-repl' ? ' active' : ''}`}
                  onClick={() => setTerminalMode('cap-repl')}
                  data-testid="terminal-mode-repl"
                >
                  CAP REPL (cds &gt;)
                </button>
              </div>
            </div>
            <div style={{ flex: 1, minHeight: 0 }}>
              <TerminalEmulator
                mode={terminalMode}
                prompt={terminalPrompt}
                history={terminalHistory}
                transcript={terminalTranscript}
                busy={busyAction !== null}
                onExecute={executeTerminalCommand}
                onComplete={completeTerminalCommand}
                onClear={clearTerminal}
                onResetSession={resetTerminalSession}
              />
            </div>
          </div>
        )}

        {/* ─── TAB 7: Platform Cockpit & CLI ─── */}
        {visibleActiveTab === 'cockpit' && (
          <div>
            {/* Interactive btp / cf CLI */}
            <div className="ide-section-card">
              <div className="ide-section-title">
                <span>Interactive CLI (btp / cf / mbt)</span>
                <button
                  type="button"
                  className="ide-chip"
                  onClick={() => {
                    setTerminalMode('platform');
                    setActiveOutputTab('terminal');
                  }}
                >
                  Open Full Terminal Emulator →
                </button>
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

        {/* ─── TAB 8: Platform Mesh Trace ─── */}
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

        {/* ─── TAB 9: MCP Gateway & Event Mesh Pipeline ─── */}
        {visibleActiveTab === 'events' && (
          <div data-testid="mcp-event-mesh-pane">
            {/* MCP Gateway Section */}
            <div className="ide-section-card">
              <div className="ide-section-title">
                <span>MCP Gateway (Model Context Protocol Tools)</span>
                <Button
                  design="Default"
                  disabled={busyAction !== null}
                  onClick={() => void runMcpGatewayList()}
                  data-testid="btn-mcp-list"
                >
                  Discover MCP Tools (tools/list)
                </Button>
              </div>

              {mcpGatewayResult?.tools && mcpGatewayResult.tools.length > 0 && (
                <div className="ide-chip-row" style={{ marginBottom: 8 }}>
                  {mcpGatewayResult.tools.map((tool) => (
                    <button
                      key={tool.name}
                      type="button"
                      className={`ide-chip${mcpToolName === tool.name ? ' active' : ''}`}
                      onClick={() => setMcpToolName(tool.name)}
                      title={tool.description || tool.name}
                    >
                      {tool.name}
                    </button>
                  ))}
                </div>
              )}

              <div className="ide-http-bar">
                <input
                  className="ide-http-input"
                  type="text"
                  aria-label="MCP Tool Name"
                  value={mcpToolName}
                  onChange={(e) => setMcpToolName(e.target.value)}
                  placeholder="approveOrder"
                  data-testid="input-mcp-tool"
                />
                <Button
                  design="Emphasized"
                  disabled={busyAction !== null || !mcpToolName.trim()}
                  onClick={handleInvokeMcpTool}
                  data-testid="btn-mcp-call"
                >
                  Invoke Tool (tools/call)
                </Button>
              </div>

              <textarea
                className="ide-http-textarea"
                aria-label="MCP Tool Arguments JSON"
                value={mcpArgsText}
                onChange={(e) => setMcpArgsText(e.target.value)}
                placeholder='{"orderId": "SO-9001"}'
                data-testid="input-mcp-args"
              />

              {mcpJsonError && (
                <div style={{ color: 'var(--ide-negative)', fontSize: 12, marginBottom: 8 }}>
                  {mcpJsonError}
                </div>
              )}

              {mcpGatewayResult && (
                <div style={{ marginTop: 6 }}>
                  <div className="ide-section-title">
                    <span>MCP Gateway Output</span>
                    <Tag design={mcpGatewayResult.ok ? 'Positive' : 'Negative'} hideStateIcon>
                      {mcpGatewayResult.ok ? 'OK' : 'ERROR'}
                    </Tag>
                  </div>
                  <pre className="ide-pre" style={{ maxHeight: 200 }} data-testid="mcp-result-pre">
                    {JSON.stringify(
                      mcpGatewayResult.result ?? { tools: mcpGatewayResult.tools ?? [] },
                      null,
                      2
                    )}
                  </pre>
                  {mcpTraceHops.length > 0 && (
                    <div style={{ marginTop: 8, fontSize: 11.5, fontFamily: 'var(--ide-mono)', color: 'var(--ide-muted)' }}>
                      Trace: {mcpTraceHops.map((h) => `${h.component}(${h.status})`).join(' → ')}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Event Mesh Real-Time Vector Grounding Section */}
            <div className="ide-section-card">
              <div className="ide-section-title">
                <span>Event Mesh → Live SAP HANA Cloud Vector Grounding</span>
                <Button
                  design="Emphasized"
                  disabled={busyAction !== null}
                  onClick={handlePublishCloudEvent}
                  data-testid="btn-publish-cloudevent"
                >
                  Publish CloudEvent → Live HANA Vector Grounding
                </Button>
              </div>

              <div className="ide-http-bar">
                <input
                  className="ide-http-input"
                  type="text"
                  aria-label="Event Mesh Topic"
                  value={eventTopic}
                  onChange={(e) => setEventTopic(e.target.value)}
                  placeholder="sap/s4/salesorder/created/v1"
                  data-testid="input-event-topic"
                />
                <input
                  className="ide-http-input"
                  type="text"
                  aria-label="CloudEvent Type"
                  value={eventType}
                  onChange={(e) => setEventType(e.target.value)}
                  placeholder="sap.s4.beh.salesorder.v1.SalesOrder.Created.v1"
                  data-testid="input-event-type"
                />
              </div>

              <textarea
                className="ide-http-textarea"
                aria-label="CloudEvent Data Payload"
                value={eventPayloadText}
                onChange={(e) => setEventPayloadText(e.target.value)}
                data-testid="input-event-payload"
              />

              <div className="ide-http-bar">
                <span className="ide-inline-label">RAG Query After Grounding:</span>
                <input
                  className="ide-http-input"
                  type="text"
                  aria-label="RAG Query After Grounding"
                  value={eventQueryAfter}
                  onChange={(e) => setEventQueryAfter(e.target.value)}
                  placeholder="Optional semantic query to run against newly grounded vectors"
                  data-testid="input-event-query"
                />
              </div>

              {eventJsonError && (
                <div style={{ color: 'var(--ide-negative)', fontSize: 12, marginBottom: 8 }}>
                  {eventJsonError}
                </div>
              )}

              {eventPipelineResult && (() => {
                const matchedSubscribers = Array.isArray(eventPipelineResult.matchedSubscribers)
                  ? eventPipelineResult.matchedSubscribers
                  : [];
                const publishedTopic =
                  typeof eventPipelineResult.event?.topic === 'string'
                    ? eventPipelineResult.event.topic
                    : undefined;
                return (
                  <div style={{ marginTop: 8 }}>
                    <div className="ide-section-title">
                      <span>
                        Matched Subscribers ({matchedSubscribers.length})
                        {publishedTopic ? ` · ${publishedTopic}` : ''}
                      </span>
                      <Tag design={eventPipelineResult.ok ? 'Positive' : 'Negative'} hideStateIcon>
                        {eventPipelineResult.ok ? 'DELIVERED' : 'FAILED'}
                      </Tag>
                    </div>

                    {!eventPipelineResult.ok && eventPipelineResult.error && (
                      <div
                        role="alert"
                        data-testid="event-pipeline-error"
                        style={{
                          padding: '8px 10px',
                          marginBottom: 8,
                          borderRadius: 6,
                          border: '1px solid var(--ide-negative)',
                          background: 'rgba(204, 25, 25, 0.08)',
                          color: 'var(--ide-negative)',
                          fontSize: 12,
                        }}
                      >
                        {eventPipelineResult.error}
                      </div>
                    )}

                    {matchedSubscribers.map((sub, idx) => (
                      <div key={`${sub.name}-${idx}`} className="ide-topo-node" style={{ marginBottom: 6 }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <strong>{sub.name}</strong>
                            <Tag design="Information" hideStateIcon>
                              {sub.runtime}
                            </Tag>
                            <code style={{ fontSize: 11.5 }}>{sub.topicPattern}</code>
                          </div>
                          <Tag design={statusTagDesign(sub.status)} hideStateIcon>
                            {String(sub.status)}
                          </Tag>
                        </div>
                        {sub.detail && (
                          <div style={{ fontSize: 12, marginTop: 4, color: 'var(--ide-muted)' }}>
                            {sub.detail}
                          </div>
                        )}
                        {Array.isArray(sub.console) && sub.console.length > 0 && (
                          <pre className="ide-pre" style={{ marginTop: 6, maxHeight: 120 }}>
                            {sub.console.map((c) => c.text).join('\n')}
                          </pre>
                        )}
                      </div>
                    ))}

                    {eventPipelineResult.ragResult !== undefined && eventPipelineResult.ragResult !== null && (
                      <div style={{ marginTop: 10 }}>
                        <div className="ide-section-title">
                          <span>Post-Grounding RAG Result</span>
                        </div>
                        <pre className="ide-pre" style={{ maxHeight: 200 }} data-testid="event-rag-result">
                          {typeof eventPipelineResult.ragResult === 'string'
                            ? eventPipelineResult.ragResult
                            : JSON.stringify(eventPipelineResult.ragResult, null, 2)}
                        </pre>
                      </div>
                    )}

                    {eventTraceHops.length > 0 && (
                      <div style={{ marginTop: 8, fontSize: 11.5, fontFamily: 'var(--ide-mono)', color: 'var(--ide-muted)' }}>
                        Pipeline Hops: {eventTraceHops.map((h) => `${h.component}(${h.status})`).join(' → ')}
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
