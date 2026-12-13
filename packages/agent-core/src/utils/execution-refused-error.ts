/** A host refused the boundary a journal record announced. Ends the run; never retried, never model-visible. */
export class ExecutionRefusedError extends Error {
  readonly code = 'EXECUTION_REFUSED';
  constructor(
    readonly refusal: { readonly code: string; readonly message: string },
    options?: { cause?: unknown },
  ) {
    super(refusal.message, options);
    this.name = 'ExecutionRefusedError';
  }
}
