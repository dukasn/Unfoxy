import type { ExtractionError, ExtractionFailureCode } from './types.js';

export class ExtractionFailure extends Error implements ExtractionError {
  constructor(
    readonly code: ExtractionFailureCode,
    message: string,
    readonly retryable = false,
  ) {
    super(message);
    this.name = 'ExtractionFailure';
  }
}
