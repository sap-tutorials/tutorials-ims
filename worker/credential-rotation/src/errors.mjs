export class WorkerHostError extends Error {
  constructor(code) {
    super('Private credential worker blocked; native details withheld.');
    this.code = code;
  }
}
export function check(ok, code) { if (!ok) throw new WorkerHostError(code); }
