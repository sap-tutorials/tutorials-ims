export interface SourceFile {
  name: string;
  content: string;
}

export interface SourceLoc {
  file: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  startByte: number;
  endByte: number;
  startUtf16: number;
  endUtf16: number;
}

export interface QuickFix {
  title: string;
  startByte: number;
  endByte: number;
  startUtf16: number;
  endUtf16: number;
  replacement: string;
}

export interface CloudDiagnostic {
  code: string;
  severity: 'error' | 'warning' | 'info';
  message: string;
  loc: SourceLoc;
  quickFix?: QuickFix;
}

export type ConsoleEntry =
  | { kind: 'text'; name?: string; text: string }
  | { kind: 'struct'; name?: string; fields: Array<[string, string]> }
  | { kind: 'table'; name?: string; columns: string[]; rows: string[][] };

export interface SyState {
  subrc: number;
  tabix: number;
  index: number;
  dbcnt: number;
  datum: string;
  uzeit: string;
  mandt: string;
  sysid: string;
  uname: string;
  langu: string;
}

export interface StackFrameInfo {
  className: string;
  methodName: string;
  loc: SourceLoc;
}

export interface RuntimeError {
  exceptionClass: string;
  message: string;
  loc: SourceLoc;
  stackTrace: StackFrameInfo[];
}

export interface UnitMethodResult {
  className: string;
  methodName: string;
  passed: boolean;
  failureMessage?: string;
  expected?: string;
  actual?: string;
  loc?: SourceLoc;
}

export interface RapRaisedEvent {
  entity: string;
  event: string;
  payloads: Array<Record<string, unknown> | unknown>;
  committed: boolean;
}

export interface ExecutionResult {
  mode: 'scratchpad' | 'adtClass';
  console: { entries: ConsoleEntry[] };
  sy: SyState;
  unitTests: UnitMethodResult[];
  fuelUsed: number;
  rapEvents?: RapRaisedEvent[];
  runtimeError?: RuntimeError;
}

export interface DataPreviewResult {
  entityName: string;
  label?: string;
  columns: Array<[string, string]>;
  rows: string[][];
  rowCount: number;
  fuelUsed: number;
}

export type DebugValueView =
  | { kind: 'scalar'; typeLabel: string; value: string }
  | { kind: 'struct'; typeLabel: string; fields: Array<[string, DebugValueView]> }
  | {
      kind: 'table';
      typeLabel: string;
      rowCount: number;
      columns: string[];
      rows: string[][];
    }
  | {
      kind: 'objRef';
      typeLabel: string;
      objectId?: number;
      attrs: Array<[string, DebugValueView]>;
    };

export interface RapBufferEntitySnapshot {
  entityName: string;
  createdCount: number;
  updatedCount: number;
  deletedCount: number;
  columns: string[];
  rows: Array<[string, string[]]>;
  lockedKeys?: string[];
  pendingEvents?: RapRaisedEvent[];
  committedEvents?: RapRaisedEvent[];
}

export interface DebugStepSnapshot {
  stepIndex: number;
  loc: SourceLoc;
  isExplicitBreakpoint: boolean;
  stackDepth: number;
  stack: StackFrameInfo[];
  sy: SyState;
  variables: Array<[string, DebugValueView]>;
  rapBuffer?: RapBufferEntitySnapshot[];
  rapEvents?: RapRaisedEvent[];
  consoleEntryCount: number;
}

export interface DebugSessionTrace {
  execution: ExecutionResult;
  steps: DebugStepSnapshot[];
  traceTruncated: boolean;
}

export interface HighlightSpan {
  startUtf16: number;
  endUtf16: number;
  kind: string;
}

export interface CompletionItem {
  label: string;
  kind: string;
  detail?: string;
  documentation?: string;
  snippet?: string;
  boost: number;
}

export interface CompletionResponse {
  fromUtf16: number;
  toUtf16: number;
  items: CompletionItem[];
}

export interface HoverInfo {
  startUtf16: number;
  endUtf16: number;
  signature: string;
  category: string;
  documentation?: string;
  fields?: Array<[string, string]>;
}

export interface DefinitionLocation {
  file: string;
  symbol: string;
  kind: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  detail?: string;
}

export interface ReferenceLocation {
  file: string;
  symbol: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  linePreview: string;
  isDefinition: boolean;
}

export interface SignatureParamInfo {
  name: string;
  kind: string;
  typeName: string;
  optional: boolean;
}

export interface SignatureHelp {
  label: string;
  callableName: string;
  activeParameter: number;
  parameters: SignatureParamInfo[];
  documentation?: string;
}

export type StarterCategory =
  | 'Full-Stack RAP'
  | 'CDS & ABAP SQL'
  | 'Modern ABAP Syntax'
  | 'Testing & Clean Core';

export interface StarterTemplate {
  id: string;
  title: string;
  category: StarterCategory;
  summary: string;
  tags: string[];
  files: SourceFile[];
  defaultActiveFile?: string;
  runUnitOnLoad?: boolean;
  publishOnLoad?: boolean;
  openFioriOnLoad?: boolean;
}

export interface TableDelta {
  table: string;
  externalName?: string;
  inserted: Array<Record<string, unknown>>;
  updated: Array<Record<string, unknown>>;
  deleted: Array<Record<string, unknown>>;
}

export interface UiHeaderInfo {
  typeName?: string;
  typeNamePlural?: string;
  titleValue?: string;
  descriptionValue?: string;
  imageUrl?: string;
}

export interface UiFacetDef {
  id: string;
  facetType: string;
  label?: string;
  position: number;
  targetElement?: string;
}

export interface UiActionAnnotation {
  dataAction: string;
  label: string;
  position: number;
}

export interface ValueHelpDef {
  entityName: string;
  element: string;
  useForValidation: boolean;
}

export interface LargeObjectDef {
  mimeType?: string;
  fileName?: string;
  acceptableMimeTypes?: string[];
}

export interface UiFieldAnnotation {
  fieldName: string;
  fieldUpper: string;
  label?: string;
  lineItemPosition?: number;
  lineItemImportance?: string;
  identificationPosition?: number;
  selectionFieldPosition?: number;
  hidden?: boolean;
  textElement?: string;
  textArrangement?: string;
  currencyCodeField?: string;
  unitOfMeasureField?: string;
  valueHelp?: ValueHelpDef;
  largeObject?: LargeObjectDef;
  defaultSearchElement?: boolean;
  lineItemActions?: UiActionAnnotation[];
  identificationActions?: UiActionAnnotation[];
}

export interface EntityUiMetadata {
  entityName: string;
  label?: string;
  searchable?: boolean;
  semanticKeys?: string[];
  headerInfo?: UiHeaderInfo;
  facets?: UiFacetDef[];
  fields?: UiFieldAnnotation[];
}

export interface ServiceFieldInfo {
  name: string;
  displayName: string;
  jsonName: string;
  edmType: string;
  isKey: boolean;
  isReadonly: boolean;
  isMandatory: boolean;
}

export interface ServiceActionInfo {
  name: string;
  isFactory: boolean;
  isStatic?: boolean;
  hasInstanceFeatures: boolean;
  params?: ServiceFieldInfo[];
}

export interface ServiceFunctionInfo {
  name: string;
  isStatic?: boolean;
  params?: ServiceFieldInfo[];
  returnType?: string;
}

export interface ServiceNavigationInfo {
  name: string;
  targetType: string;
  isCollection: boolean;
}

export interface ServiceEntityInfo {
  alias: string;
  entityName: string;
  keys: string[];
  actions: string[];
  hasBdef: boolean;
  hasDcl: boolean;
  withDraft?: boolean;
  hasCreate?: boolean;
  hasUpdate?: boolean;
  hasDelete?: boolean;
  readonlyFields?: string[];
  mandatoryFields?: string[];
  fields?: ServiceFieldInfo[];
  actionDefs?: ServiceActionInfo[];
  functions?: ServiceFunctionInfo[];
  navigationProperties?: ServiceNavigationInfo[];
  uiMetadata?: EntityUiMetadata;
}

export interface ODataServiceInfo {
  name: string;
  displayName: string;
  label?: string;
  basePath: string;
  entities: ServiceEntityInfo[];
}

export interface HttpRequestData {
  method: string;
  path: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  body?: string;
}

export interface HttpResponseData {
  status: number;
  reason: string;
  headers: Record<string, string>;
  body: string;
}

export interface RuntimeContextInput {
  uname?: string;
  datum?: string;
  uzeit?: string;
  timezone?: string;
  langu?: string;
  roles?: string[];
}

export interface SapMessageItem {
  code?: string;
  message: string;
  target?: string;
  numericSeverity: 1 | 2 | 3 | 4;
  transition?: boolean;
}

export interface DocumentSymbol {
  name: string;
  kind:
    | 'class'
    | 'interface'
    | 'method'
    | 'type'
    | 'view'
    | 'table'
    | 'behavior'
    | 'action'
    | 'function'
    | 'determination'
    | 'validation'
    | 'event'
    | 'service'
    | 'role'
    | 'field'
    | 'constant'
    | 'message';
  line: number;
  column: number;
  endLine?: number;
  detail?: string;
  containerName?: string;
}

export interface HttpInvokeResult {
  ok: boolean;
  response: HttpResponseData;
  tableDeltas?: TableDelta[];
  rapEvents?: RapRaisedEvent[];
  console: { entries: ConsoleEntry[] };
  plainConsole: string;
  sy: SyState;
  fuelUsed: number;
  runtimeError?: RuntimeError;
}

export interface ServiceHistoryEntry {
  id: number;
  timestamp: string;
  kind: 'odata' | 'http';
  target: string;
  method: string;
  path: string;
  status: number;
  elapsedMs: number;
  fuelUsed: number;
  deltaCount: number;
  headers?: Record<string, string>;
  body?: string;
  roles?: string;
  user?: string;
  date?: string;
  timezone?: string;
}

export type OutputTabId =
  | 'console'
  | 'services'
  | 'fiori'
  | 'debug'
  | 'preview'
  | 'unit'
  | 'problems'
  | 'references'
  | 'disasm';
export type DockPosition = 'right' | 'bottom';
