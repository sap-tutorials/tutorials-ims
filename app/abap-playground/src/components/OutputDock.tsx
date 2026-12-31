import { useMemo, useState } from 'react';
import { Button } from '@ui5/webcomponents-react/Button';
import { Input } from '@ui5/webcomponents-react/Input';
import { MessageStrip } from '@ui5/webcomponents-react/MessageStrip';
import { Option } from '@ui5/webcomponents-react/Option';
import { Select } from '@ui5/webcomponents-react/Select';
import { Tag } from '@ui5/webcomponents-react/Tag';
import type { DebugValueView, OutputTabId, RapRaisedEvent } from '../types/playground';
import { resolveDebugPath } from '../lib/ide-helpers';
import { usePlaygroundStore } from '../store/usePlaygroundStore';
import { ServicesPanel } from './ServicesPanel';
import { FioriPreview } from './FioriPreview';

function DebugValueRenderer({ view }: { view: DebugValueView }) {
  if (view.kind === 'scalar') {
    return <div style={{ fontFamily: 'var(--ide-mono)', marginTop: 3 }}>{view.value || '""'}</div>;
  }
  if (view.kind === 'struct') {
    return (
      <table className="horizon-data-table" style={{ marginTop: 6, marginBottom: 0 }}>
        <tbody>
          {view.fields.map(([k, fv]) => (
            <tr key={k}>
              <th>{k}</th>
              <td>{fv.kind === 'scalar' ? fv.value : fv.typeLabel}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  if (view.kind === 'table') {
    if (view.rowCount === 0) {
      return <div style={{ color: 'var(--ide-muted)', fontSize: 12 }}>[empty table: 0 rows]</div>;
    }
    return (
      <table className="horizon-data-table" style={{ marginTop: 6, marginBottom: 0 }}>
        <thead>
          <tr>
            {view.columns.map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {view.rows.map((r, rIdx) => (
            <tr key={rIdx}>
              {r.map((cell, cIdx) => (
                <td key={cIdx}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  if (view.kind === 'objRef') {
    if (!view.objectId) {
      return <div style={{ color: 'var(--ide-muted)', fontSize: 12 }}>&lt;initial ref&gt;</div>;
    }
    return (
      <div>
        <div style={{ fontFamily: 'var(--ide-mono)', fontSize: 12 }}>&lt;obj#{view.objectId}&gt;</div>
        {view.attrs.length > 0 && (
          <table className="horizon-data-table" style={{ marginTop: 4, marginBottom: 0 }}>
            <tbody>
              {view.attrs.map(([ak, av]) => (
                <tr key={ak}>
                  <th>{ak}</th>
                  <td>{av.kind === 'scalar' ? av.value : av.typeLabel}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    );
  }
  return null;
}

export function OutputDock({ style }: { style?: React.CSSProperties }) {
  const activeOutputTab = usePlaygroundStore((s) => s.activeOutputTab);
  const setActiveOutputTab = usePlaygroundStore((s) => s.setActiveOutputTab);
  const diagnostics = usePlaygroundStore((s) => s.diagnostics);
  const execution = usePlaygroundStore((s) => s.execution);
  const availableEntities = usePlaygroundStore((s) => s.availableEntities);
  const selectedPreviewEntity = usePlaygroundStore((s) => s.selectedPreviewEntity);
  const previewResult = usePlaygroundStore((s) => s.previewResult);
  const previewError = usePlaygroundStore((s) => s.previewError);
  const disassembly = usePlaygroundStore((s) => s.disassembly);
  const breakpoints = usePlaygroundStore((s) => s.breakpoints);
  const breakpointConditions = usePlaygroundStore((s) => s.breakpointConditions);
  const watchExpressions = usePlaygroundStore((s) => s.watchExpressions);
  const debugTrace = usePlaygroundStore((s) => s.debugTrace);
  const debugStepIdx = usePlaygroundStore((s) => s.debugStepIdx);
  const publishedProgramId = usePlaygroundStore((s) => s.publishedProgramId);
  const publishedServices = usePlaygroundStore((s) => s.publishedServices);
  const publishedHttpHandlers = usePlaygroundStore((s) => s.publishedHttpHandlers);
  const references = usePlaygroundStore((s) => s.references);
  const referencesSymbol = usePlaygroundStore((s) => s.referencesSymbol);
  const busyAction = usePlaygroundStore((s) => s.busyAction);

  const files = usePlaygroundStore((s) => s.files);
  const selectFile = usePlaygroundStore((s) => s.selectFile);
  const jumpToLocation = usePlaygroundStore((s) => s.jumpToLocation);
  const updateFileContent = usePlaygroundStore((s) => s.updateFileContent);
  const runDataPreview = usePlaygroundStore((s) => s.runDataPreview);
  const runUnitTests = usePlaygroundStore((s) => s.runUnitTests);
  const runDisassembly = usePlaygroundStore((s) => s.runDisassembly);
  const publishServices = usePlaygroundStore((s) => s.publishServices);
  const openFioriPreview = usePlaygroundStore((s) => s.openFioriPreview);
  const toggleBreakpoint = usePlaygroundStore((s) => s.toggleBreakpoint);
  const setBreakpointCondition = usePlaygroundStore((s) => s.setBreakpointCondition);
  const addWatchExpression = usePlaygroundStore((s) => s.addWatchExpression);
  const removeWatchExpression = usePlaygroundStore((s) => s.removeWatchExpression);
  const startDebug = usePlaygroundStore((s) => s.startDebug);
  const debugStepBack = usePlaygroundStore((s) => s.debugStepBack);
  const debugStepInto = usePlaygroundStore((s) => s.debugStepInto);
  const debugStepOver = usePlaygroundStore((s) => s.debugStepOver);
  const debugStepOut = usePlaygroundStore((s) => s.debugStepOut);
  const debugContinue = usePlaygroundStore((s) => s.debugContinue);
  const debugStop = usePlaygroundStore((s) => s.debugStop);

  const [newWatchExpr, setNewWatchExpr] = useState('');

  const flatBreakpoints = useMemo(() => {
    const out: Array<{ file: string; line: number; condition: string }> = [];
    for (const [file, lines] of Object.entries(breakpoints)) {
      for (const line of lines) {
        out.push({
          file,
          line,
          condition: breakpointConditions[`${file}:${line}`] ?? '',
        });
      }
    }
    return out;
  }, [breakpoints, breakpointConditions]);

  const unitByClass = useMemo(() => {
    const map = new Map<string, NonNullable<typeof execution>['unitTests']>();
    for (const u of execution?.unitTests ?? []) {
      const list = map.get(u.className) ?? [];
      list.push(u);
      map.set(u.className, list);
    }
    return [...map.entries()];
  }, [execution]);

  const unitCount = execution?.unitTests?.length ?? 0;
  const probCount = diagnostics.length;
  const refCount = references.length;
  const liveSvcCount = publishedServices.length + publishedHttpHandlers.length;

  const tabs: Array<{ id: OutputTabId; label: string }> = [
    { id: 'console', label: 'ADT Console' },
    {
      id: 'services',
      label:
        publishedProgramId !== null
          ? `Services (${liveSvcCount} live)`
          : 'Services (OData/HTTP)',
    },
    { id: 'fiori', label: 'Fiori Preview' },
    {
      id: 'debug',
      label: debugTrace
        ? `Debugger (${debugStepIdx + 1}/${debugTrace.steps.length})`
        : 'Debugger (/h)',
    },
    { id: 'preview', label: 'Data Preview (F8)' },
    { id: 'unit', label: unitCount > 0 ? `ABAP Unit (${unitCount})` : 'ABAP Unit' },
    { id: 'problems', label: probCount > 0 ? `Problems (${probCount})` : 'Problems' },
    { id: 'references', label: refCount > 0 ? `References (${refCount})` : 'References' },
    { id: 'disasm', label: 'Bytecode' },
  ];

  const onSelectTab = (id: OutputTabId) => {
    if (id === 'disasm' && !disassembly) {
      void runDisassembly();
      return;
    }
    if (id === 'preview' && !previewResult) {
      void runDataPreview(null);
      return;
    }
    if (id === 'services' && publishedProgramId === null) {
      setActiveOutputTab('services');
      const hasPotentialService = files.some((f) => {
        const l = f.name.toLowerCase();
        return (
          l.includes('.srvd') ||
          l.endsWith('.srvdsrv') ||
          f.content.toLowerCase().includes('if_http_service_extension')
        );
      });
      if (hasPotentialService) {
        void publishServices();
      }
      return;
    }
    if (id === 'fiori') {
      if (publishedProgramId === null) {
        const hasPotentialSrvd = files.some((f) => {
          const l = f.name.toLowerCase();
          return l.includes('.srvd') || l.endsWith('.srvdsrv');
        });
        if (hasPotentialSrvd) {
          void openFioriPreview();
          return;
        }
      }
      setActiveOutputTab('fiori');
      return;
    }
    setActiveOutputTab(id);
  };

  const applyQuickFixInStore = (
    fileName: string,
    startUtf16: number,
    endUtf16: number,
    replacement: string
  ) => {
    const f = files.find((x) => x.name === fileName);
    if (!f) return;
    const next = (
      f.content.slice(0, startUtf16) +
      replacement +
      f.content.slice(endUtf16)
    ).replace(/^\n+/, '');
    updateFileContent(fileName, next);
    selectFile(fileName);
  };

  return (
    <section className="ide-output-pane" style={style} aria-label="Output and Inspection Tools">
      <div className="ide-output-tabs">
        <div className="ide-output-tab-list" role="tablist">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={activeOutputTab === t.id}
              className={`ide-output-tab-btn ${activeOutputTab === t.id ? 'active' : ''}`}
              onClick={() => onSelectTab(t.id)}
              data-testid={`out-tab-${t.id}`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {activeOutputTab === 'preview' && availableEntities.length > 0 && (
          <Select
            accessibleName="Select Entity for Data Preview"
            onChange={(e) => {
              const val = e.detail.selectedOption?.getAttribute('data-entity');
              if (val) void runDataPreview(val);
            }}
          >
            {availableEntities.map((ent) => (
              <Option key={ent} data-entity={ent} selected={ent === selectedPreviewEntity}>
                {ent}
              </Option>
            ))}
          </Select>
        )}
      </div>

      <div className="ide-output-body" data-testid="output-body">
        {/* 0. OData V4 & ICM HTTP Service Binding / Tester */}
        {activeOutputTab === 'services' && <ServicesPanel />}

        {/* 0b. Annotation-Driven SAP Fiori Elements Previewer */}
        {activeOutputTab === 'fiori' && <FioriPreview />}

        {/* 1. ADT Console */}
        {activeOutputTab === 'console' && (
          <>
            {execution?.runtimeError && (
              <div style={{ marginBottom: 12 }}>
                <MessageStrip design="Negative" hideCloseButton>
                  <b>{execution.runtimeError.exceptionClass}</b> (
                  {execution.runtimeError.loc.file}:{execution.runtimeError.loc.line}) —{' '}
                  {execution.runtimeError.message}
                </MessageStrip>
              </div>
            )}
            {!execution ? (
              <div style={{ color: 'var(--ide-muted)' }}>
                Press <b>Run (F9)</b> to execute in WebAssembly.
              </div>
            ) : execution.console.entries.length === 0 && !execution.runtimeError ? (
              <div style={{ color: 'var(--ide-muted)' }}>
                Execution completed cleanly with no console output (
                <code>sy-subrc = {execution.sy.subrc}</code>).
              </div>
            ) : (
              execution.console.entries.map((entry, idx) => (
                <div key={idx} style={{ marginBottom: 14 }}>
                  {entry.name && <div className="horizon-section-caption">{entry.name}</div>}
                  {entry.kind === 'text' && (
                    <pre className="horizon-console-pre">{entry.text}</pre>
                  )}
                  {entry.kind === 'struct' && (
                    <table className="horizon-data-table">
                      <tbody>
                        {entry.fields.map(([k, v]) => (
                          <tr key={k}>
                            <th>{k}</th>
                            <td>{v}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  {entry.kind === 'table' && (
                    <table className="horizon-data-table">
                      <thead>
                        <tr>
                          {entry.columns.map((c) => (
                            <th key={c}>{c}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {entry.rows.map((r, rIdx) => (
                          <tr key={rIdx}>
                            {r.map((cell, cIdx) => (
                              <td key={cIdx}>{cell}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              ))
            )}
          </>
        )}

        {/* 2. Interactive Time-Travel Debugger (/h) */}
        {activeOutputTab === 'debug' && (
          <>
            {/* Conditional Breakpoints Manager (always visible when breakpoints exist) */}
            {flatBreakpoints.length > 0 && (
              <div className="debug-subcard" data-testid="debug-breakpoints-panel">
                <div className="horizon-section-caption">
                  Conditional Breakpoints ({flatBreakpoints.length})
                </div>
                {flatBreakpoints.map((bp) => (
                  <div key={`${bp.file}:${bp.line}`} className="debug-bp-row">
                    <button
                      type="button"
                      className="debug-bp-loc-btn"
                      onClick={() => jumpToLocation(bp.file, bp.line, 1)}
                    >
                      <span className="cm-bp-dot">●</span> {bp.file}:{bp.line}
                    </button>
                    <Input
                      placeholder="Condition (e.g. lv_i > 3 or ls_row-price >= 500)"
                      value={bp.condition}
                      onInput={(e) => setBreakpointCondition(bp.file, bp.line, e.target.value)}
                      style={{ flex: 1, fontFamily: 'var(--ide-mono)' }}
                      data-testid={`bp-cond-${bp.file}-${bp.line}`}
                    />
                    <button
                      type="button"
                      className="ide-file-tab-close"
                      title="Remove breakpoint"
                      aria-label={`Remove breakpoint ${bp.file}:${bp.line}`}
                      onClick={() => toggleBreakpoint(bp.file, bp.line)}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}

            {!debugTrace ? (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                  alignItems: 'flex-start',
                }}
              >
                <div style={{ color: 'var(--ide-muted)', lineHeight: 1.55 }}>
                  Click the left editor gutter next to any line number to toggle a red <b>●</b>{' '}
                  breakpoint (optionally attach a condition like <code>lv_i &gt; 3</code>), or
                  launch the deterministic Time-Travel Debugger directly.
                </div>
                <Button design="Emphasized" onClick={() => void startDebug()}>
                  Start Debugger (/h)
                </Button>
              </div>
            ) : (
              (() => {
                const step = debugTrace.steps[debugStepIdx];
                const total = debugTrace.steps.length;
                const allEvents: RapRaisedEvent[] = [
                  ...(step.rapEvents ?? []),
                  ...(step.rapBuffer ?? []).flatMap((eb) => [
                    ...(eb.pendingEvents ?? []),
                    ...(eb.committedEvents ?? []),
                  ]),
                ];
                return (
                  <div>
                    <div
                      style={{
                        display: 'flex',
                        gap: 6,
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        marginBottom: 10,
                        paddingBottom: 8,
                        borderBottom: '1px solid var(--ide-border)',
                      }}
                    >
                      <Tag design="Critical" hideStateIcon>
                        Step {debugStepIdx + 1} / {total}
                      </Tag>
                      <Button
                        design="Default"
                        disabled={debugStepIdx === 0}
                        onClick={debugStepBack}
                        tooltip="Time-travel one statement backward"
                      >
                        ◀ Back
                      </Button>
                      <Button
                        design="Default"
                        disabled={debugStepIdx >= total - 1}
                        onClick={debugStepInto}
                      >
                        Into (F5)
                      </Button>
                      <Button
                        design="Default"
                        disabled={debugStepIdx >= total - 1}
                        onClick={debugStepOver}
                      >
                        Over (F6)
                      </Button>
                      <Button
                        design="Default"
                        disabled={debugStepIdx >= total - 1}
                        onClick={debugStepOut}
                      >
                        Out (F7)
                      </Button>
                      <Button
                        design="Emphasized"
                        disabled={debugStepIdx >= total - 1}
                        onClick={debugContinue}
                      >
                        Continue (F8)
                      </Button>
                      <Button design="Transparent" onClick={debugStop}>
                        Stop
                      </Button>
                    </div>

                    {/* Expanded `sy` Strip */}
                    <div className="debug-sy-strip" data-testid="debug-sy-strip">
                      <span>
                        <b>sy-subrc:</b> {step.sy.subrc}
                      </span>
                      <span>
                        <b>sy-tabix:</b> {step.sy.tabix}
                      </span>
                      <span>
                        <b>sy-index:</b> {step.sy.index}
                      </span>
                      <span>
                        <b>sy-dbcnt:</b> {step.sy.dbcnt}
                      </span>
                      <span>
                        <b>sy-uname:</b> {step.sy.uname}
                      </span>
                      <span>
                        <b>sy-datum:</b> {step.sy.datum}
                      </span>
                      <span>
                        <b>sy-uzeit:</b> {step.sy.uzeit}
                      </span>
                      <span>
                        <b>sy-langu:</b> {step.sy.langu}
                      </span>
                      <span>
                        <b>At:</b> {step.loc.file}:{step.loc.line}
                      </span>
                    </div>

                    {/* Watch Expressions Panel */}
                    <div className="debug-subcard" data-testid="debug-watch-panel">
                      <div className="horizon-section-caption">
                        Watch Expressions ({watchExpressions.length})
                      </div>
                      <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
                        <Input
                          placeholder="Add watch path (e.g. ls_row-price, lt_flights[1]-carrid, sy-subrc)…"
                          value={newWatchExpr}
                          onInput={(e) => setNewWatchExpr(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && newWatchExpr.trim()) {
                              addWatchExpression(newWatchExpr);
                              setNewWatchExpr('');
                            }
                          }}
                          style={{ flex: 1, fontFamily: 'var(--ide-mono)' }}
                          data-testid="debug-watch-input"
                        />
                        <Button
                          design="Default"
                          onClick={() => {
                            if (!newWatchExpr.trim()) return;
                            addWatchExpression(newWatchExpr);
                            setNewWatchExpr('');
                          }}
                          data-testid="debug-watch-add"
                        >
                          Add Watch
                        </Button>
                      </div>
                      {watchExpressions.length > 0 && (
                        <table className="horizon-data-table" style={{ marginBottom: 0 }}>
                          <thead>
                            <tr>
                              <th>Expression</th>
                              <th>Type</th>
                              <th>Value</th>
                              <th style={{ width: 36 }} />
                            </tr>
                          </thead>
                          <tbody>
                            {watchExpressions.map((expr) => {
                              const res = resolveDebugPath(step.variables, step.sy, expr);
                              return (
                                <tr key={expr}>
                                  <td>
                                    <b>{expr}</b>
                                  </td>
                                  <td style={{ color: 'var(--tok-type)' }}>
                                    {res.typeLabel ?? '—'}
                                  </td>
                                  <td
                                    style={{
                                      color: res.found ? undefined : 'var(--ide-muted)',
                                    }}
                                  >
                                    {res.value}
                                  </td>
                                  <td>
                                    <button
                                      type="button"
                                      className="ide-file-tab-close"
                                      aria-label={`Remove watch ${expr}`}
                                      onClick={() => removeWatchExpression(expr)}
                                    >
                                      ×
                                    </button>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      )}
                    </div>

                    <div className="horizon-section-caption">Call Stack ({step.stack.length})</div>
                    <div style={{ marginBottom: 12 }}>
                      {step.stack.map((fr, fIdx) => (
                        <button
                          key={fIdx}
                          type="button"
                          onClick={() => jumpToLocation(fr.loc.file, fr.loc.line, fr.loc.column)}
                          style={{
                            width: '100%',
                            padding: '5px 9px',
                            marginBottom: 4,
                            borderRadius: 4,
                            cursor: 'pointer',
                            fontFamily: 'var(--ide-mono)',
                            fontSize: 12,
                            color: 'var(--ide-text)',
                            background: 'var(--ide-surface-subtle)',
                            border: '1px solid var(--ide-border)',
                            borderLeft: fIdx === 0 ? '3px solid var(--ide-brand)' : undefined,
                            display: 'flex',
                            justifyContent: 'space-between',
                          }}
                        >
                          <span>
                            {fr.className}-&gt;{fr.methodName}
                          </span>
                          <span style={{ color: 'var(--ide-muted)' }}>
                            {fr.loc.file}:{fr.loc.line}
                          </span>
                        </button>
                      ))}
                    </div>

                    {/* RAP Transactional Buffer, Locked Keys & Business Events */}
                    {((step.rapBuffer && step.rapBuffer.length > 0) || allEvents.length > 0) && (
                      <div style={{ marginBottom: 12 }} data-testid="debug-rap-buffer">
                        <div className="horizon-section-caption">
                          RAP Transactional Buffer (Uncommitted LUW, Locks &amp; Events)
                        </div>
                        {(step.rapBuffer ?? []).map((eb) => (
                          <div key={eb.entityName} style={{ marginBottom: 8 }}>
                            <div style={{ fontSize: 12, marginBottom: 4 }}>
                              <b>{eb.entityName}</b> — created: {eb.createdCount} · updated:{' '}
                              {eb.updatedCount} · deleted: {eb.deletedCount}
                            </div>
                            {eb.lockedKeys && eb.lockedKeys.length > 0 && (
                              <div
                                style={{
                                  display: 'flex',
                                  gap: 4,
                                  flexWrap: 'wrap',
                                  alignItems: 'center',
                                  marginBottom: 5,
                                  fontSize: 11.5,
                                }}
                              >
                                <span style={{ color: 'var(--ide-muted)', fontWeight: 600 }}>
                                  🔒 Locked Keys:
                                </span>
                                {eb.lockedKeys.map((lk) => (
                                  <Tag key={lk} design="Critical" hideStateIcon>
                                    {lk}
                                  </Tag>
                                ))}
                              </div>
                            )}
                            {eb.rows.length > 0 && (
                              <table className="horizon-data-table">
                                <thead>
                                  <tr>
                                    <th>Op</th>
                                    {eb.columns.map((c) => (
                                      <th key={c}>{c}</th>
                                    ))}
                                  </tr>
                                </thead>
                                <tbody>
                                  {eb.rows.map(([op, vals], rIdx) => (
                                    <tr key={rIdx}>
                                      <td>
                                        <b>{op}</b>
                                      </td>
                                      {vals.map((v, cIdx) => (
                                        <td key={cIdx}>{v}</td>
                                      ))}
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            )}
                          </div>
                        ))}
                        {allEvents.length > 0 && (
                          <div style={{ marginTop: 6 }}>
                            <div
                              style={{
                                fontSize: 11.5,
                                fontWeight: 700,
                                color: 'var(--ide-muted)',
                                marginBottom: 4,
                              }}
                            >
                              Business Events ({allEvents.length})
                            </div>
                            {allEvents.map((ev, eIdx) => (
                              <div key={eIdx} className="debug-event-card">
                                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                                  <b>
                                    {ev.entity}~{ev.event}
                                  </b>
                                  <Tag
                                    design={ev.committed ? 'Positive' : 'Critical'}
                                    hideStateIcon
                                  >
                                    {ev.committed ? 'Committed' : 'Pending'}
                                  </Tag>
                                </div>
                                <pre
                                  className="horizon-console-pre"
                                  style={{ margin: '4px 0 0', fontSize: 11.5 }}
                                >
                                  {JSON.stringify(ev.payloads, null, 2)}
                                </pre>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    <div className="horizon-section-caption">
                      Variables &amp; Internal Tables ({step.variables.length})
                    </div>
                    {step.variables.length === 0 ? (
                      <div style={{ color: 'var(--ide-muted)', fontSize: 12 }}>
                        (No local variables initialized yet in this frame)
                      </div>
                    ) : (
                      step.variables.map(([vname, vview]) => (
                        <div
                          key={vname}
                          style={{
                            padding: '7px 10px',
                            borderRadius: 6,
                            border: '1px solid var(--ide-border)',
                            background: 'var(--ide-surface-subtle)',
                            marginBottom: 8,
                          }}
                        >
                          <div
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              fontFamily: 'var(--ide-mono)',
                              fontSize: 12,
                            }}
                          >
                            <b>{vname}</b>
                            <span style={{ color: 'var(--tok-type)' }}>{vview.typeLabel}</span>
                          </div>
                          <DebugValueRenderer view={vview} />
                        </div>
                      ))
                    )}
                  </div>
                );
              })()
            )}
          </>
        )}

        {/* 3. F8 Data Preview */}
        {activeOutputTab === 'preview' && (
          <>
            {previewError && (
              <MessageStrip design="Negative" hideCloseButton>
                {previewError}
              </MessageStrip>
            )}
            {previewResult && (
              <div>
                <div className="horizon-section-caption">
                  {previewResult.entityName}
                  {previewResult.label ? ` — ${previewResult.label}` : ''} (
                  {previewResult.rowCount} rows)
                </div>
                <table className="horizon-data-table">
                  <thead>
                    <tr>
                      {previewResult.columns.map(([cname, ctype]) => (
                        <th key={cname}>
                          <div>{cname}</div>
                          <div
                            style={{
                              fontSize: 10.5,
                              fontWeight: 400,
                              color: 'var(--ide-muted)',
                            }}
                          >
                            {ctype}
                          </div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {previewResult.rows.map((r, rIdx) => (
                      <tr key={rIdx}>
                        {r.map((cell, cIdx) => (
                          <td key={cIdx}>{cell}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}

        {/* 4. ABAP Unit Results (with Expected vs Actual diff + Run Class / Run Method) */}
        {activeOutputTab === 'unit' && (
          <>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 10,
              }}
            >
              <span className="horizon-section-caption" style={{ marginBottom: 0 }}>
                ABAP Unit Runner
              </span>
              <Button
                design="Emphasized"
                disabled={busyAction !== null}
                onClick={() => void runUnitTests()}
                data-testid="unit-run-all-btn"
              >
                Run All Tests
              </Button>
            </div>
            {!execution?.unitTests || execution.unitTests.length === 0 ? (
              <div style={{ color: 'var(--ide-muted)' }}>
                Click <b>Run All Tests</b> above to execute all <code>FOR TESTING</code> test
                classes in the workspace.
              </div>
            ) : (
              unitByClass.map(([clsName, methods]) => (
                <div key={clsName} className="unit-class-group" data-testid={`unit-class-${clsName}`}>
                  <div className="unit-class-header">
                    <span>
                      <b>{clsName}</b> ({methods.filter((m) => m.passed).length}/{methods.length}{' '}
                      passed)
                    </span>
                    <Button
                      design="Transparent"
                      disabled={busyAction !== null}
                      onClick={() => void runUnitTests({ testClass: clsName })}
                      data-testid={`unit-run-class-${clsName}`}
                    >
                      ▶ Run Class
                    </Button>
                  </div>
                  {methods.map((u, idx) => (
                    <div key={`${u.className}:${u.methodName}:${idx}`} style={{ marginBottom: 8 }}>
                      <div className="unit-method-row">
                        <div style={{ flex: 1 }}>
                          <MessageStrip
                            design={u.passed ? 'Positive' : 'Negative'}
                            hideCloseButton
                          >
                            <b>{u.passed ? 'PASS' : 'FAIL'}</b> {u.className}-&gt;{u.methodName}
                            {u.failureMessage ? ` — ${u.failureMessage}` : ''}
                          </MessageStrip>
                        </div>
                        <Button
                          design="Transparent"
                          disabled={busyAction !== null}
                          onClick={() =>
                            void runUnitTests({
                              testClass: u.className,
                              testMethod: u.methodName,
                            })
                          }
                          data-testid={`unit-run-method-${u.methodName}`}
                        >
                          ▶ Run Method
                        </Button>
                      </div>

                      {!u.passed && (u.expected !== undefined || u.actual !== undefined) && (
                        <div className="unit-diff-grid" data-testid={`unit-diff-${u.methodName}`}>
                          <div className="unit-diff-box unit-diff-expected">
                            <div className="unit-diff-title">Expected</div>
                            <pre className="unit-diff-pre">{u.expected ?? '(empty)'}</pre>
                          </div>
                          <div className="unit-diff-box unit-diff-actual">
                            <div className="unit-diff-title">Actual</div>
                            <pre className="unit-diff-pre">{u.actual ?? '(empty)'}</pre>
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ))
            )}
          </>
        )}

        {/* 5. Problems & Cloud Gatekeeper Quick Fixes */}
        {activeOutputTab === 'problems' && (
          <>
            {diagnostics.length === 0 ? (
              <MessageStrip design="Positive" hideCloseButton>
                0 errors — Workspace complies with ABAP for Cloud Development (Language Version 5).
              </MessageStrip>
            ) : (
              diagnostics.map((d, idx) => (
                <div
                  key={idx}
                  style={{
                    padding: '8px 10px',
                    borderRadius: 6,
                    border: '1px solid var(--ide-border)',
                    marginBottom: 8,
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 10,
                  }}
                >
                  <button
                    type="button"
                    style={{
                      cursor: 'pointer',
                      textAlign: 'left',
                      background: 'transparent',
                      border: 'none',
                      padding: 0,
                      color: 'inherit',
                      flex: 1,
                    }}
                    onClick={() => jumpToLocation(d.loc.file, d.loc.line, d.loc.column)}
                  >
                    <div style={{ fontWeight: 700, fontSize: 12 }}>
                      {d.loc.file}:{d.loc.line}:{d.loc.column} [{d.code}]
                    </div>
                    <div style={{ fontSize: 12.5, marginTop: 2 }}>{d.message}</div>
                  </button>
                  {d.quickFix && (
                    <Button
                      design="Positive"
                      onClick={() =>
                        applyQuickFixInStore(
                          d.loc.file,
                          d.quickFix!.startUtf16,
                          d.quickFix!.endUtf16,
                          d.quickFix!.replacement
                        )
                      }
                    >
                      💡 {d.quickFix.title}
                    </Button>
                  )}
                </div>
              ))
            )}
          </>
        )}

        {/* 6. Where-Used References (Shift+F12) */}
        {activeOutputTab === 'references' && (
          <>
            {references.length === 0 ? (
              <div style={{ color: 'var(--ide-muted)', lineHeight: 1.55 }}>
                Place your cursor on any ABAP class, interface, method, attribute, variable, or CDS
                entity and press <b>Shift + F12</b> to list all workspace references. Press{' '}
                <b>F12</b>, <b>F3</b>, or <b>Ctrl/Cmd + Click</b> to jump straight to its
                definition.
              </div>
            ) : (
              <div>
                <div className="horizon-section-caption">
                  Where-Used{referencesSymbol ? `: ${referencesSymbol}` : ''} ({references.length}{' '}
                  {references.length === 1 ? 'reference' : 'references'})
                </div>
                {references.map((r, idx) => (
                  <button
                    key={`${r.file}:${r.line}:${r.column}:${idx}`}
                    type="button"
                    className="abap-ref-row"
                    style={{ width: '100%', textAlign: 'left' }}
                    onClick={() => jumpToLocation(r.file, r.line, r.column)}
                    data-testid={`reference-row-${idx}`}
                  >
                    <div className="abap-ref-header">
                      <span className="abap-ref-loc">
                        {r.file}:{r.line}:{r.column}
                      </span>
                      {r.isDefinition && (
                        <Tag design="Information" hideStateIcon>
                          Definition
                        </Tag>
                      )}
                    </div>
                    <div className="abap-ref-preview">{r.linePreview}</div>
                  </button>
                ))}
              </div>
            )}
          </>
        )}

        {/* 7. Bytecode Disassembly */}
        {activeOutputTab === 'disasm' && <pre className="horizon-console-pre">{disassembly}</pre>}
      </div>
    </section>
  );
}
