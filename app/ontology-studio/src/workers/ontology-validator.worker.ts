/// <reference lib="webworker" />
// Web Worker for off-main-thread Turtle parsing & OWL/SHACL validation (#3473).

import { parseTurtleToModel } from '@tutorials/ontology/rdf-model.js';
import { validateOntology } from '@tutorials/ontology/validator.js';
import type { ParseError } from '@tutorials/ontology/rdf-model.js';
import type { ValidationResult } from '@tutorials/ontology/validator.js';

export interface ValidateWorkerRequest {
  id: number;
  turtleSource: string;
  defaultNamespace?: string;
  fallbackPrefixes?: Record<string, string>;
}

export interface ValidateWorkerResponse {
  id: number;
  parseError: ParseError | null;
  diagnostics: ValidationResult;
}

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

workerScope.onmessage = (event: MessageEvent<ValidateWorkerRequest>) => {
  const { id, turtleSource, defaultNamespace, fallbackPrefixes } = event.data;
  const parsed = parseTurtleToModel(turtleSource);
  if (parsed.parseError) {
    const isPrefixErr = /undefined prefix|unknown prefix/i.test(parsed.parseError.message);
    const diagnostics: ValidationResult = {
      valid: false,
      errors: [
        {
          code: isPrefixErr ? 'RDF_UNDECLARED_PREFIX' : 'RDF_SYNTAX_ERROR',
          severity: 'error',
          subjectIri: null,
          predicateIri: null,
          message: parsed.parseError.message,
          line: parsed.parseError.line || 1,
          column: parsed.parseError.column || 1,
          quickFix: isPrefixErr ? 'Add the missing @prefix declaration via Prefix Manager.' : null,
        },
      ],
      warnings: [],
      infos: [],
    };
    const response: ValidateWorkerResponse = {
      id,
      parseError: parsed.parseError,
      diagnostics,
    };
    workerScope.postMessage(response);
    return;
  }

  const effectivePrefixes =
    Object.keys(parsed.prefixes).length > 0
      ? parsed.prefixes
      : fallbackPrefixes || parsed.prefixes;

  const diagnostics = validateOntology({
    store: parsed.store,
    prefixes: effectivePrefixes,
    turtleSource,
    defaultNamespace,
  });

  const response: ValidateWorkerResponse = {
    id,
    parseError: null,
    diagnostics,
  };
  workerScope.postMessage(response);
};
