import { parseTurtleToModel, type ParseError } from '@tutorials/ontology/rdf-model.js';
import { validateOntology, type ValidationResult } from '@tutorials/ontology/validator.js';
import type {
  ValidateWorkerRequest,
  ValidateWorkerResponse,
} from '../workers/ontology-validator.worker';

export interface ValidationClientResult {
  parseError: ParseError | null;
  diagnostics: ValidationResult;
}

function validateSync(
  turtleSource: string,
  defaultNamespace?: string,
  fallbackPrefixes?: Record<string, string>
): ValidationClientResult {
  const parsed = parseTurtleToModel(turtleSource);
  if (parsed.parseError) {
    const isPrefixErr = /undefined prefix|unknown prefix/i.test(parsed.parseError.message);
    return {
      parseError: parsed.parseError,
      diagnostics: {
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
      },
    };
  }
  const effectivePrefixes =
    Object.keys(parsed.prefixes).length > 0
      ? parsed.prefixes
      : fallbackPrefixes || parsed.prefixes;
  return {
    parseError: null,
    diagnostics: validateOntology({
      store: parsed.store,
      prefixes: effectivePrefixes,
      turtleSource,
      defaultNamespace,
    }),
  };
}

interface PendingEntry {
  turtleSource: string;
  defaultNamespace?: string;
  fallbackPrefixes?: Record<string, string>;
  resolve: (res: ValidationClientResult) => void;
}

class OntologyValidationClient {
  private worker: Worker | null = null;
  private workerFailed = false;
  private seq = 0;
  private pending = new Map<number, PendingEntry>();

  private flushPendingWithSyncFallback(): void {
    for (const [, entry] of this.pending) {
      entry.resolve(
        validateSync(entry.turtleSource, entry.defaultNamespace, entry.fallbackPrefixes)
      );
    }
    this.pending.clear();
  }

  private ensureWorker(): Worker | null {
    if (this.workerFailed || typeof Worker === 'undefined') return null;
    if (this.worker) return this.worker;
    try {
      const worker = new Worker(
        new URL('../workers/ontology-validator.worker.ts', import.meta.url),
        { type: 'module' }
      );
      worker.onmessage = (event: MessageEvent<ValidateWorkerResponse>) => {
        const { id, parseError, diagnostics } = event.data;
        const entry = this.pending.get(id);
        if (entry) {
          this.pending.delete(id);
          entry.resolve({ parseError, diagnostics });
        }
      };
      worker.onerror = () => {
        this.workerFailed = true;
        this.worker?.terminate();
        this.worker = null;
        this.flushPendingWithSyncFallback();
      };
      this.worker = worker;
      return worker;
    } catch {
      this.workerFailed = true;
      return null;
    }
  }

  async validate(
    turtleSource: string,
    defaultNamespace?: string,
    fallbackPrefixes?: Record<string, string>
  ): Promise<ValidationClientResult> {
    const worker = this.ensureWorker();
    if (!worker) {
      return validateSync(turtleSource, defaultNamespace, fallbackPrefixes);
    }

    const id = ++this.seq;
    return new Promise<ValidationClientResult>((resolve) => {
      this.pending.set(id, {
        turtleSource,
        defaultNamespace,
        fallbackPrefixes,
        resolve,
      });
      const req: ValidateWorkerRequest = {
        id,
        turtleSource,
        defaultNamespace,
        fallbackPrefixes,
      };
      try {
        worker.postMessage(req);
      } catch {
        this.pending.delete(id);
        this.workerFailed = true;
        this.worker?.terminate();
        this.worker = null;
        resolve(validateSync(turtleSource, defaultNamespace, fallbackPrefixes));
      }
    });
  }

  dispose(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.flushPendingWithSyncFallback();
  }
}

export const ontologyValidationClient = new OntologyValidationClient();
