import { describe, expect, it } from 'vitest';
import { ExtractionFailure } from './errors.js';

describe('ExtractionFailure', () => {
  it('retains a stable category and retry hint across runtime boundaries', () => {
    const failure = new ExtractionFailure('challenge-required', 'Verification is needed.', true);
    expect(failure).toMatchObject({
      name: 'ExtractionFailure',
      code: 'challenge-required',
      message: 'Verification is needed.',
      retryable: true,
    });
  });
});
