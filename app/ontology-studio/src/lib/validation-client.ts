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

function validateSync(turtleSource: string, defaultNamespace?: string): ValidationClientResult {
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
  return {
    parseError: null,
    diagnostics: validateOntology({
      store: parsed.store,
      prefixes: parsed.prefixes,
      turtleSource,
      defaultNamespace,
    }),
  };
}

class OntologyValidationClient {
  private worker: Worker | null = null;
  private workerFailed = false;
  private seq = 0;
  private pending = new Map<
    number,
    { resolve: (res: ValidationClientResult) => void; reject: (err: unknown) => void }
  >();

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
        for (const [, entry] of this.pending) {
          entry.reject(new Error('Validation worker failed'));
        }
        this.pending.clear();
      };
      this.worker = worker;
      return worker;
    } catch {
      this.workerFailed = true;
      return null;
    }
  }

  async validate(turtleSource: string, defaultNamespace?: string): Promise<ValidationClientResult> {
    const worker = this.ensureWorker();
    if (!worker) {
      return validateSync(turtleSource, defaultNamespace);
    }

    const id = ++this.seq;
    return new Promise<ValidationClientResult>((resolve) => {
      this.pending.set(id, {
        resolve,
        reject: () => resolve(validateSync(turtleSource, defaultNamespace)),
      });
      const req: ValidateWorkerRequest = { id, turtleSource, defaultNamespace };
      worker.postMessage(req);
    });
  }

  dispose(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.pending.clear();
  }
}

export const ontologyValidationClient = new OntologyValidationClient();
