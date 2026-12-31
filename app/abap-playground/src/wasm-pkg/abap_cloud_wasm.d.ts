/* tslint:disable */
/* eslint-disable */

export function applyQuickFixesJson(req_json: string): string;

export function checkWorkspaceJson(req_json: string): string;

export function compileDeltaSqlJson(req_json: string): string;

export function compileScriptWorkspaceJson(req_json: string): string;

export function compileSqlJson(req_json: string): string;

export function completeAtJson(req_json: string): string;

export function debugWorkspaceJson(req_json: string): string;

export function disassembleWorkspaceJson(req_json: string): string;

export function disposeProgramJson(req_json: string): string;

export function expandScratchpadJson(req_json: string): string;

export function findDefinitionAtJson(req_json: string): string;

export function findReferencesAtJson(req_json: string): string;

export function formatSourceJson(req_json: string): string;

export function handleHttpJson(req_json: string): string;

export function handleOdataJson(req_json: string): string;

export function highlightSourceJson(req_json: string): string;

export function hoverAtJson(req_json: string): string;

export function invokeScriptJson(req_json: string): string;

export function listObjectTypesJson(): string;

export function previewEntityJson(req_json: string): string;

export function runWorkspaceJson(req_json: string): string;

export function scaffoldObjectJson(req_json: string): string;

export function signatureHelpAtJson(req_json: string): string;

export function validateObjectCreationJson(req_json: string): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly applyQuickFixesJson: (a: number, b: number) => [number, number];
    readonly checkWorkspaceJson: (a: number, b: number) => [number, number];
    readonly compileDeltaSqlJson: (a: number, b: number) => [number, number];
    readonly compileScriptWorkspaceJson: (a: number, b: number) => [number, number];
    readonly compileSqlJson: (a: number, b: number) => [number, number];
    readonly completeAtJson: (a: number, b: number) => [number, number];
    readonly debugWorkspaceJson: (a: number, b: number) => [number, number];
    readonly disassembleWorkspaceJson: (a: number, b: number) => [number, number];
    readonly disposeProgramJson: (a: number, b: number) => [number, number];
    readonly expandScratchpadJson: (a: number, b: number) => [number, number];
    readonly findDefinitionAtJson: (a: number, b: number) => [number, number];
    readonly findReferencesAtJson: (a: number, b: number) => [number, number];
    readonly formatSourceJson: (a: number, b: number) => [number, number];
    readonly handleHttpJson: (a: number, b: number) => [number, number];
    readonly handleOdataJson: (a: number, b: number) => [number, number];
    readonly highlightSourceJson: (a: number, b: number) => [number, number];
    readonly hoverAtJson: (a: number, b: number) => [number, number];
    readonly invokeScriptJson: (a: number, b: number) => [number, number];
    readonly listObjectTypesJson: () => [number, number];
    readonly previewEntityJson: (a: number, b: number) => [number, number];
    readonly runWorkspaceJson: (a: number, b: number) => [number, number];
    readonly scaffoldObjectJson: (a: number, b: number) => [number, number];
    readonly signatureHelpAtJson: (a: number, b: number) => [number, number];
    readonly validateObjectCreationJson: (a: number, b: number) => [number, number];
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
