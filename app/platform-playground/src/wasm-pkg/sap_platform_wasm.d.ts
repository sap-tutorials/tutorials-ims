/* tslint:disable */
/* eslint-disable */

export function compileCapCdsJson(req_json: string): string;

export function getStarterTemplatesJson(): string;

export function highlightSourceJson(req_json: string): string;

export function importCapExternalJson(req_json: string): string;

export function runCapReplJson(req_json: string): string;

export function runCapTestSuiteJson(req_json: string): string;

export function runCapWorkspaceJson(req_json: string): string;

export function runEventMeshPipelineJson(req_json: string): string;

export function runMcpGatewayJson(req_json: string): string;

export function runMeshRequestJson(req_json: string): string;

export function runPlatformCliSessionJson(req_json: string): string;

export function runPlatformSimJson(req_json: string): string;

export function runPythonNotebookJson(req_json: string): string;

export function runPythonWorkspaceJson(req_json: string): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly compileCapCdsJson: (a: number, b: number) => [number, number];
    readonly getStarterTemplatesJson: () => [number, number];
    readonly highlightSourceJson: (a: number, b: number) => [number, number];
    readonly importCapExternalJson: (a: number, b: number) => [number, number];
    readonly runCapReplJson: (a: number, b: number) => [number, number];
    readonly runCapTestSuiteJson: (a: number, b: number) => [number, number];
    readonly runCapWorkspaceJson: (a: number, b: number) => [number, number];
    readonly runEventMeshPipelineJson: (a: number, b: number) => [number, number];
    readonly runMcpGatewayJson: (a: number, b: number) => [number, number];
    readonly runMeshRequestJson: (a: number, b: number) => [number, number];
    readonly runPlatformCliSessionJson: (a: number, b: number) => [number, number];
    readonly runPlatformSimJson: (a: number, b: number) => [number, number];
    readonly runPythonNotebookJson: (a: number, b: number) => [number, number];
    readonly runPythonWorkspaceJson: (a: number, b: number) => [number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
