import type { NotebookCell, NotebookCellResult } from '../lib/ipynb';

export type { NotebookCell, NotebookCellResult };

export type RuntimeMode = 'cap' | 'python' | 'platform' | 'mesh';

export type PlaygroundMode = 'standard' | 'notebook' | 'terminal' | 'repl';

export type EditorViewMode = 'code' | 'notebook';

export type TerminalMode = 'platform' | 'cap-repl';

export type PersonaId = 'admin' | 'viewer' | 'developer' | 'anonymous';

export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export type OutputTab =
  | 'console'
  | 'http'
  | 'ui5'
  | 'cds'
  | 'tests'
  | 'terminal'
  | 'cockpit'
  | 'mesh'
  | 'events';

export interface SourceFile {
  name: string;
  content: string;
}

export interface ConsoleEntry {
  level: 'log' | 'info' | 'warn' | 'error' | 'debug' | string;
  text: string;
  data?: unknown;
}

export interface QuickFix {
  title: string;
  replacement?: string;
}

export interface PlatformDiagnostic {
  code: string;
  severity: 'error' | 'warning' | 'info' | string;
  message: string;
  file?: string;
  line?: number;
  column?: number;
  quickFix?: QuickFix;
}

export interface HttpResponseData {
  status: number;
  headers: Record<string, string>;
  body: string;
  json?: unknown;
}

export interface CdsDdlOutput {
  sqlite: string;
  hana: string;
}

export interface CapRunResult {
  ok: boolean;
  response?: HttpResponseData;
  console: ConsoleEntry[];
  diagnostics: PlatformDiagnostic[];
  csn?: unknown;
  ddl?: CdsDdlOutput;
  edmx?: string;
  entities: string[];
  fuelUsed: number;
}

export interface CapCompileResult {
  ok: boolean;
  csn: unknown;
  ddl: CdsDdlOutput;
  edmx: string;
  diagnostics: PlatformDiagnostic[];
  entities: string[];
  services: string[];
}

export interface PythonTableResult {
  name: string;
  columns: string[];
  rows: Record<string, unknown>[];
}

export interface PythonRunResult {
  ok: boolean;
  console: ConsoleEntry[];
  diagnostics: PlatformDiagnostic[];
  tables?: PythonTableResult[] | Record<string, unknown[]>;
  fuelUsed: number;
  error?: string;
}

export interface MtaNode {
  id: string;
  name?: string;
  kind: 'module' | 'resource' | string;
  type?: string;
  path?: string;
}

export interface MtaEdge {
  from: string;
  to: string;
  label?: string;
}

export interface MtaGraph {
  id: string;
  version: string;
  nodes: MtaNode[];
  edges: MtaEdge[];
  deployOrder: string[];
}

export interface RouteTraceStep {
  rule?: string;
  source?: string;
  target?: string;
  destination?: string;
  service?: string;
  authenticationType?: string;
  scope?: string;
  matched?: boolean;
  status?: number;
  detail?: string;
}

export interface RouteTrace {
  requestPath?: string;
  matchedRoute?: RouteTraceStep;
  steps?: RouteTraceStep[];
  allowed?: boolean;
  reason?: string;
}

export interface PlatformTopologySpace {
  name: string;
  runtime?: string;
  apps?: Array<{ name: string; state?: string; routes?: string[]; instances?: number; memory?: string }>;
  services?: Array<{ name: string; label?: string; plan?: string; boundTo?: string[] }>;
}

export interface PlatformTopologySubaccount {
  id?: string;
  name: string;
  region?: string;
  subdomain?: string;
  environments?: Array<{
    name: string;
    type?: string;
    org?: string;
    spaces?: PlatformTopologySpace[];
    namespaces?: string[];
  }>;
  entitlements?: Array<{ service: string; plan: string; quota?: number | string }>;
}

export interface PlatformTopology {
  globalAccount?: {
    id?: string;
    name: string;
    commercialModel?: string;
  };
  subaccounts?: PlatformTopologySubaccount[];
  [key: string]: unknown;
}

export interface PlatformSimResult {
  ok: boolean;
  console: ConsoleEntry[];
  diagnostics: PlatformDiagnostic[];
  topology: PlatformTopology;
  vcapServices: Record<string, unknown>;
  vcapApplication: Record<string, unknown>;
  mtaGraph?: MtaGraph;
  routeTrace?: RouteTrace;
  jwt?: Record<string, unknown>;
  events: Array<{ timestamp?: string; type: string; source?: string; detail: string }>;
  auditLog: Array<{ timestamp?: string; actor?: string; action: string; resource?: string; outcome?: string }>;
}

export interface MeshHop {
  seq: number;
  component: string;
  runtime: string;
  action: string;
  target: string;
  status: number | string;
  detail: string;
  metadata?: Record<string, unknown>;
}

export interface MeshRunResult {
  ok: boolean;
  response: HttpResponseData;
  trace: {
    hops: MeshHop[];
  };
  console: ConsoleEntry[];
  diagnostics: PlatformDiagnostic[];
  vcapServices: Record<string, unknown>;
  jwt?: Record<string, unknown>;
  fuelUsed: number;
}

/* ─── v0.2.0 WASM Capability Result Types ────────────────────────────────── */

export type TerminalAnsiKind = 'info' | 'success' | 'warn' | 'error' | 'dim' | 'cmd' | 'json';

export interface PlatformCliLine {
  text: string;
  ansiKind?: TerminalAnsiKind | string;
}

export interface TerminalTranscriptEntry {
  command?: string;
  prompt?: string;
  lines: Array<{
    text: string;
    ansiKind?: TerminalAnsiKind;
  }>;
}

export interface PlatformCliSessionResult {
  ok: boolean;
  cwd: string;
  prompt: string;
  lines: PlatformCliLine[];
  completions?: string[];
  topology: PlatformTopology;
  vcapServices: Record<string, unknown>;
  vcapApplication: Record<string, unknown>;
  mtaGraph?: MtaGraph;
  events: Array<{ timestamp?: string; type: string; source?: string; detail: string }>;
  auditLog: Array<{ timestamp?: string; actor?: string; action: string; resource?: string; outcome?: string }>;
}

export interface PythonNotebookResult {
  ok: boolean;
  cells: NotebookCellResult[];
  totalFuelUsed: number;
  diagnostics: PlatformDiagnostic[];
}

export interface CapTestCaseResult {
  name: string;
  ok: boolean;
  message?: string;
  durationMs: number;
}

export interface CapTestSuiteResult {
  ok: boolean;
  total: number;
  passed: number;
  failed: number;
  cases: CapTestCaseResult[];
  console: ConsoleEntry[];
  diagnostics: PlatformDiagnostic[];
  fuelUsed: number;
}

export interface CapReplResult {
  ok: boolean;
  output: string;
  value?: unknown;
  console: ConsoleEntry[];
  diagnostics: PlatformDiagnostic[];
  fuelUsed: number;
}

export interface CapImportExternalResult {
  ok: boolean;
  cdsFileName: string;
  cdsContent: string;
  entities: string[];
  diagnostics: PlatformDiagnostic[];
}

export interface McpToolDefinition {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface McpGatewayResult {
  ok: boolean;
  tools?: McpToolDefinition[];
  result?: unknown;
  trace: { hops?: MeshHop[] } | MeshHop[] | unknown;
  diagnostics: PlatformDiagnostic[];
}

export interface EventMeshSubscriberResult {
  name: string;
  runtime: string;
  topicPattern: string;
  status: number | string;
  console: ConsoleEntry[];
  detail: string;
}

export interface EventMeshPipelineResult {
  ok: boolean;
  error?: string;
  event?: Record<string, unknown>;
  matchedSubscribers?: EventMeshSubscriberResult[];
  ragResult?: unknown;
  trace?: { hops?: MeshHop[] } | MeshHop[] | unknown;
  diagnostics?: PlatformDiagnostic[];
}

export interface HighlightSpan {
  startUtf16: number;
  endUtf16: number;
  kind: string;
}

export interface StarterTemplate {
  id: string;
  runtime: RuntimeMode;
  mode?: PlaygroundMode;
  title: string;
  subtitle: string;
  description: string;
  defaultFile: string;
  defaultRequest?: {
    method: HttpMethod;
    path: string;
    body?: string;
  };
  defaultCommand?: string;
  quickEndpoints?: Array<{
    label: string;
    method: HttpMethod;
    path: string;
    body?: string;
  }>;
  files: SourceFile[];
}

export interface PersonaInfo {
  id: PersonaId;
  label: string;
  user: string;
  roles: string[];
  scopes: string[];
  description: string;
}
